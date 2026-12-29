import type { AppEvent, ImportConversationBody } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob } from "../db/blobs.ts";
import {
	createConversation,
	getConversation,
	softDeleteConversation,
} from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { listMessages } from "../db/messages.ts";
import {
	createProject,
	listDocumentChunks,
	listProjectDocuments,
	requireProject,
	trashProject,
} from "../db/projects.ts";
import {
	createTextProjectDocument,
	getProjectDocumentText,
	uploadProjectDocument,
} from "../projects/documents.ts";
import { pdfBytes } from "../tools/web-fetch/fixtures.ts";
import { createOperations, type Operations } from "./operations.ts";

const NOW = 1000;
const CLEANUP = "blob cleanup";

let db: Db;
let operations: Operations;
let now: number;
// The published events and the started cleanups of unused blobs, in order.
let log: (AppEvent | typeof CLEANUP)[];
// What a subscriber reads from the database when it receives each event.
let stored: unknown[];

function readBack(event: AppEvent): unknown {
	if (event.type === "conversation") {
		const row = getConversation(db, event.id);
		return {
			title: row?.title,
			projectId: row?.projectId,
			deletedAt: row?.deletedAt,
			seenAt: row?.seenAt,
			messages: listMessages(db, event.id).length,
		};
	}
	if (event.type === "project") {
		const { name, deletedAt } = requireProject(db, event.projectId);
		return {
			name,
			deletedAt,
			documents: listProjectDocuments(db, event.projectId).map(
				(document) =>
					`${document.name}: ${getProjectDocumentText(db, event.projectId, document.id).text}`,
			),
		};
	}
	return undefined;
}

beforeEach(() => {
	db = openMemoryDatabase();
	now = NOW;
	log = [];
	stored = [];
	operations = createOperations({
		db,
		events: {
			publish(event) {
				expect(db.$client.inTransaction).toBe(false);
				log.push(event);
				stored.push(readBack(event));
			},
		},
		config: { getConfig: () => ({ providers: {}, presets: [] }) },
		runner: {
			checkOpen: () => {},
			startReply: () => {},
			stopConversations: () => Promise.reject(new Error("not expected")),
			forget: () => {},
			// Never settles: the operations must not wait for it.
			whenIdle() {
				expect(db.$client.inTransaction).toBe(false);
				log.push(CLEANUP);
				return new Promise(() => {});
			},
		},
		now: () => now,
	});
});

afterEach(() => {
	db.$client.close();
});

// What was published and what was stored then, since the last call.
function published() {
	return { log: log.splice(0), stored: stored.splice(0) };
}

function conversation(id: string, detail = true): AppEvent {
	return { type: "conversation", id, detail };
}

function project(projectId: string): AppEvent {
	return { type: "project", projectId };
}

function conversationState(values: Record<string, unknown> = {}) {
	return {
		title: "Chat",
		projectId: null,
		deletedAt: null,
		seenAt: null,
		messages: 0,
		...values,
	};
}

function projectRow(values: Record<string, unknown> = {}) {
	return { name: "Research", deletedAt: null, documents: [], ...values };
}

function withCode(code: string) {
	return expect.objectContaining({ code });
}

// Makes the statements of an operation fail while it writes.
function failOn(statement: string): void {
	db.$client.exec(
		`CREATE TRIGGER fail BEFORE ${statement} BEGIN SELECT RAISE(ABORT, 'write failed'); END`,
	);
}

describe("Conversations", () => {
	const newConversation = (projectId: string | null = null) =>
		createConversation(db, { title: "Chat", projectId, now: 1 }).id;
	const newProject = () => createProject(db, { name: "Research", now: 1 }).id;

	it("reports a created conversation", () => {
		const projectId = newProject();
		const created = operations.conversations.create({
			title: "Chat",
			projectId,
		});
		expect(created).toMatchObject({ createdAt: NOW, updatedAt: NOW });
		expect(published()).toEqual({
			log: [conversation(created.id)],
			stored: [conversationState({ projectId })],
		});
	});

	it("reports an updated conversation", () => {
		const id = newConversation();
		const projectId = newProject();
		const updated = operations.conversations.update(id, {
			title: "Trip",
			projectId,
		});
		expect(updated).toMatchObject({ id, title: "Trip", projectId });
		expect(published()).toEqual({
			log: [conversation(id)],
			stored: [conversationState({ title: "Trip", projectId })],
		});
	});

	it("reports a conversation moved to the trash and restored", () => {
		const id = newConversation();
		expect(operations.conversations.trash(id).deletedAt).toBe(NOW);
		expect(published()).toEqual({
			log: [conversation(id)],
			stored: [conversationState({ deletedAt: NOW })],
		});
		expect(operations.conversations.restore(id).deletedAt).toBeNull();
		expect(published()).toEqual({
			log: [conversation(id)],
			stored: [conversationState()],
		});
	});

	it("reports a seen conversation without its details", () => {
		const id = newConversation();
		operations.conversations.markSeen(id);
		expect(published()).toEqual({
			log: [conversation(id, false)],
			stored: [conversationState({ seenAt: NOW })],
		});
	});

	describe("import", () => {
		const body = (
			values: Partial<ImportConversationBody> = {},
		): ImportConversationBody => ({
			title: "Chat",
			createdAt: 1,
			updatedAt: 2,
			source: { service: "other", id: "1", updatedAt: null },
			messages: [
				{
					key: "q",
					parentKey: null,
					role: "user",
					content: [{ type: "text", text: "Q" }],
					createdAt: 1,
				},
			],
			activeLeafKey: null,
			...values,
		});

		it("reports the conversation", () => {
			const imported = operations.conversations.import(body());
			const { id } = imported.conversation;
			expect(Object.keys(imported.messageIds)).toEqual(["q"]);
			expect(published()).toEqual({
				log: [conversation(id)],
				stored: [conversationState({ seenAt: NOW, messages: 1 })],
			});
		});

		it("reports the conversation, then its project", () => {
			const projectId = newProject();
			const { id } = operations.conversations.import(
				body({ projectId }),
			).conversation;
			expect(published()).toEqual({
				log: [conversation(id), project(projectId)],
				stored: [
					conversationState({ projectId, seenAt: NOW, messages: 1 }),
					projectRow(),
				],
			});
		});

		it("reports nothing when it fails", () => {
			operations.conversations.import(body());
			published();
			expect(() => operations.conversations.import(body())).toThrow(
				withCode("already_imported"),
			);
			expect(log).toEqual([]);
		});
	});

	it("reports nothing when a change fails", () => {
		const projectId = newProject();
		const id = newConversation(projectId);
		trashProject(db, projectId, 2);
		const { conversations } = operations;
		expect(() => conversations.create({ projectId })).toThrow(
			withCode("invalid_reference"),
		);
		expect(() =>
			conversations.update(id, { title: "Trip", activeLeafId: "missing" }),
		).toThrow(withCode("invalid_reference"));
		expect(() => conversations.trash("missing")).toThrow(withCode("not_found"));
		expect(() => conversations.restore(id)).toThrow(
			withCode("project_deleted"),
		);
		expect(() => conversations.markSeen("missing")).toThrow(
			withCode("not_found"),
		);
		expect(() => conversations.markSeen(id)).toThrow(withCode("not_found"));
		expect(log).toEqual([]);
	});
});

describe("Projects", () => {
	let id: string;

	beforeEach(() => {
		id = createProject(db, { name: "Research", now: 1 }).id;
	});

	const newDocument = () =>
		createTextProjectDocument(db, {
			projectId: id,
			name: "Memo",
			text: "old",
			now: 1,
		});

	it("reports a created project", () => {
		const created = operations.projects.create({ name: "Trip" });
		expect(created).toMatchObject({ createdAt: NOW, updatedAt: NOW });
		expect(published()).toEqual({
			log: [project(created.id)],
			stored: [projectRow({ name: "Trip" })],
		});
	});

	it("reports an updated project", () => {
		const updated = operations.projects.update(id, { name: "Trip" });
		expect(updated).toMatchObject({ name: "Trip", updatedAt: NOW });
		expect(published()).toEqual({
			log: [project(id)],
			stored: [projectRow({ name: "Trip" })],
		});
	});

	it("reports the conversations moved with a project, then the project", () => {
		const add = () =>
			createConversation(db, { title: "Chat", projectId: id, now: 1 }).id;
		const ids = [add(), add()];
		softDeleteConversation(db, add(), 2);

		const expectChanges = (deletedAt: number | null) => {
			const changes = published();
			expect(changes.log.slice(0, -1)).toHaveLength(ids.length);
			expect(changes.log.slice(0, -1)).toEqual(
				expect.arrayContaining(ids.map((each) => conversation(each))),
			);
			expect(changes.log.at(-1)).toEqual(project(id));
			expect(changes.stored).toEqual([
				...ids.map(() => conversationState({ projectId: id, deletedAt })),
				projectRow({ deletedAt }),
			]);
		};
		operations.projects.trash(id);
		expectChanges(NOW);
		expect(operations.projects.restore(id)).toMatchObject({
			id,
			deletedAt: null,
			conversationCount: 2,
		});
		expectChanges(null);
	});

	it("reports a created document", () => {
		const document = operations.projects.createTextDocument({
			projectId: id,
			name: "Memo",
			text: "text",
		});
		expect(document).toMatchObject({ createdAt: NOW, updatedAt: NOW });
		expect(published()).toEqual({
			log: [project(id)],
			stored: [projectRow({ documents: ["Memo: text"] })],
		});
	});

	it("reports an uploaded document once it is saved, with the time then", async () => {
		const upload = operations.projects.uploadDocument({
			projectId: id,
			name: "paper.pdf",
			bytes: pdfBytes({ pages: [["Hello"]] }),
		});
		expect(log).toEqual([]);
		now = NOW + 5;
		expect(await upload).toMatchObject({
			createdAt: NOW + 5,
			updatedAt: NOW + 5,
		});
		expect(published()).toEqual({
			log: [project(id)],
			stored: [
				projectRow({
					documents: [expect.stringMatching(/^paper\.pdf: .*Hello/s)],
				}),
			],
		});
	});

	it("reports a renamed document", () => {
		const document = newDocument();
		expect(
			operations.projects.updateDocument(id, document.id, { name: "Note" }),
		).toEqual({ ...document, name: "Note", updatedAt: NOW });
		expect(published()).toEqual({
			log: [project(id)],
			stored: [projectRow({ documents: ["Note: old"] })],
		});
	});

	it("deletes unused blobs after reporting a changed text", () => {
		const document = newDocument();
		expect(
			operations.projects.updateDocument(id, document.id, {
				name: "Note",
				text: "new",
			}),
		).toMatchObject({ name: "Note", updatedAt: NOW });
		expect(published()).toEqual({
			log: [project(id), CLEANUP],
			stored: [projectRow({ documents: ["Note: new"] })],
		});
	});

	it("reports a changed type, keeping the blobs", () => {
		const document = newDocument();
		expect(
			operations.projects.updateDocument(id, document.id, {
				mediaType: "text/markdown",
			}),
		).toEqual({ ...document, mediaType: "text/markdown", updatedAt: NOW });
		expect(published()).toEqual({
			log: [project(id)],
			stored: [projectRow({ documents: ["Memo: old"] })],
		});
	});

	it("changes the name, the text and the type together", () => {
		const document = newDocument();
		const updated = operations.projects.updateDocument(id, document.id, {
			name: "Note",
			text: "new",
			mediaType: "text/markdown",
		});
		expect(updated).toMatchObject({
			name: "Note",
			mediaType: "text/markdown",
			textChars: 3,
			updatedAt: NOW,
		});
		expect(getBlob(db, updated.fileHash)?.mediaType).toBe(
			"text/markdown; charset=utf-8",
		);
		expect(published()).toEqual({
			log: [project(id), CLEANUP],
			stored: [projectRow({ documents: ["Note: new"] })],
		});
	});

	it("deletes unused blobs after reporting a deleted document", () => {
		const document = newDocument();
		operations.projects.deleteDocument(id, document.id);
		expect(published()).toEqual({
			log: [project(id), CLEANUP],
			stored: [projectRow()],
		});
	});

	it("changes neither the name nor the text when the text cannot be changed", async () => {
		const document = await uploadProjectDocument(db, {
			projectId: id,
			name: "paper.pdf",
			bytes: pdfBytes({ pages: [["Hello"]] }),
		});
		expect(() =>
			operations.projects.updateDocument(id, document.id, {
				name: "Note",
				text: "new",
			}),
		).toThrow(withCode("document_not_editable"));
		expect(listProjectDocuments(db, id)).toEqual([document]);
		expect(log).toEqual([]);
	});

	it("changes nothing when the type cannot be changed", async () => {
		const memo = newDocument();
		const pdf = await uploadProjectDocument(db, {
			projectId: id,
			name: "paper.pdf",
			bytes: pdfBytes({ pages: [["Hello"]] }),
		});
		const change = (document: { id: string }, mediaType: string) => () =>
			operations.projects.updateDocument(id, document.id, {
				name: "Note",
				mediaType,
			});
		expect(change(pdf, "text/plain")).toThrow(
			withCode("document_not_editable"),
		);
		expect(change(memo, "image/png")).toThrow(
			withCode("unsupported_media_type"),
		);
		expect(() =>
			operations.projects.updateDocument(id, memo.id, {
				text: "new",
				mediaType: "image/png",
			}),
		).toThrow(withCode("unsupported_media_type"));
		expect(listProjectDocuments(db, id)).toEqual([memo, pdf]);
		expect(getProjectDocumentText(db, id, memo.id).text).toBe("old");
		expect(log).toEqual([]);
	});

	it("changes neither the name, the text nor the type when the name cannot be changed", () => {
		const document = newDocument();
		const chunks = listDocumentChunks(db, document.id);
		// Lets the text and the type be written.
		failOn("UPDATE OF name ON project_documents");
		expect(() =>
			operations.projects.updateDocument(id, document.id, {
				name: "Note",
				text: "new",
				mediaType: "text/markdown",
			}),
		).toThrow("write failed");
		expect(listProjectDocuments(db, id)).toEqual([document]);
		expect(getProjectDocumentText(db, id, document.id).text).toBe("old");
		expect(listDocumentChunks(db, document.id)).toEqual(chunks);
		expect(log).toEqual([]);
	});

	it("reports nothing when a change of a project fails", () => {
		const { projects } = operations;
		expect(() => projects.trash("missing")).toThrow(withCode("not_found"));
		expect(() => projects.restore("missing")).toThrow(withCode("not_found"));
		trashProject(db, id, 2);
		expect(() => projects.update(id, { name: "Trip" })).toThrow(
			withCode("project_deleted"),
		);
		failOn("INSERT ON projects");
		expect(() => projects.create({ name: "Trip" })).toThrow("write failed");
		expect(log).toEqual([]);
	});

	it("reports nothing and keeps the blobs when a change of a document fails", async () => {
		const { projects } = operations;
		const document = newDocument();
		trashProject(db, id, 2);
		const deleted = withCode("project_deleted");
		const input = { projectId: id, name: "Memo" };
		expect(() => projects.createTextDocument({ ...input, text: "" })).toThrow(
			deleted,
		);
		await expect(
			projects.uploadDocument({ ...input, bytes: new Uint8Array() }),
		).rejects.toThrow(deleted);
		expect(() =>
			projects.updateDocument(id, document.id, { text: "new" }),
		).toThrow(deleted);
		expect(() => projects.deleteDocument(id, document.id)).toThrow(deleted);
		expect(log).toEqual([]);
	});

	it("reports nothing when the project goes to the trash during an upload", async () => {
		const upload = operations.projects.uploadDocument({
			projectId: id,
			name: "paper.pdf",
			bytes: pdfBytes({ pages: [["Hello"]] }),
		});
		trashProject(db, id, 2);
		await expect(upload).rejects.toThrow(withCode("project_deleted"));
		expect(listProjectDocuments(db, id)).toEqual([]);
		expect(log).toEqual([]);
	});
});
