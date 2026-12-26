import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createConversation,
	getConversation,
	listConversations,
	restoreConversation,
	softDeleteConversation,
	updateConversation,
} from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { createGeneration } from "./generations.ts";
import { addMessage } from "./messages.ts";
import {
	createProject,
	createProjectDocument,
	deleteProjectDocument,
	listDocumentChunks,
	listProjectDocuments,
	listProjects,
	replaceDocumentChunks,
	requireProject,
	requireProjectDocument,
	restoreProject,
	trashProject,
	updateProject,
	updateProjectDocument,
} from "./projects.ts";
import { purgeProject } from "./purge.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

const notFound = expect.objectContaining({
	name: "RepositoryError",
	code: "not_found",
});

function repositoryError(code: string) {
	return expect.objectContaining({ name: "RepositoryError", code });
}

function count(table: string): number {
	return (
		db.$client
			.prepare<[], number>(`SELECT count(*) FROM ${table}`)
			.pluck()
			.get() ?? Number.NaN
	);
}

function document(projectId: string, name: string, now = 10) {
	return createProjectDocument(db, {
		projectId,
		name,
		mediaType: "text/markdown",
		fileHash: `hash-${name}`,
		textHash: `hash-${name}`,
		textChars: 5,
		now,
	});
}

function ftsMatches(phrase: string): number[] {
	return db.$client
		.prepare<[string], number>(
			"SELECT rowid FROM project_document_fts WHERE project_document_fts MATCH ? ORDER BY rowid",
		)
		.pluck()
		.all(`"${phrase}"`);
}

describe("projects", () => {
	it("are created, read, updated and listed with their activity", () => {
		const created = createProject(db, {
			name: "Research",
			presetId: "p1",
			instructions: "Be precise",
			now: 100,
		});
		expect(created).toMatchObject({
			name: "Research",
			presetId: "p1",
			instructions: "Be precise",
			createdAt: 100,
			updatedAt: 100,
		});
		expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(requireProject(db, created.id)).toEqual({
			...created,
			deletedAt: null,
			lastActivityAt: 100,
			documentCount: 0,
			conversationCount: 0,
		});

		const updated = updateProject(db, created.id, {
			name: "Renamed",
			presetId: null,
			now: 200,
		});
		expect(updated).toEqual({
			...created,
			name: "Renamed",
			presetId: null,
			updatedAt: 200,
		});
		expect(updateProject(db, created.id, {})).toEqual(updated);
		expect(
			updateProject(db, created.id, { instructions: null, now: 300 }),
		).toMatchObject({ instructions: null, updatedAt: 300 });

		document(created.id, "a");
		document(created.id, "b");
		expect(listProjects(db)).toEqual([
			{
				...requireProject(db, created.id),
				lastActivityAt: 100,
				documentCount: 2,
			},
		]);
	});

	it("are not found when they do not exist", () => {
		expect(() => requireProject(db, "missing")).toThrow(notFound);
		expect(() => updateProject(db, "missing", { name: "x" })).toThrow(notFound);
		expect(() => updateProject(db, "missing", {})).toThrow(notFound);
		expect(() => trashProject(db, "missing")).toThrow(notFound);
		expect(() => restoreProject(db, "missing")).toThrow(notFound);
		expect(() => purgeProject(db, "missing")).toThrow(notFound);
	});

	it("are listed by their latest activity, newest first", () => {
		const a = createProject(db, { name: "a", now: 100 });
		const b = createProject(db, { name: "b", now: 200 });
		const c = createProject(db, { name: "c", now: 300 });
		const order = () => listProjects(db).map((p) => [p.name, p.lastActivityAt]);
		// Without conversations, by creation time.
		expect(order()).toEqual([
			["c", 300],
			["b", 200],
			["a", 100],
		]);

		const inA = createConversation(db, { projectId: a.id, now: 150 });
		expect(order()).toEqual([
			["c", 300],
			["b", 200],
			["a", 150],
		]);
		// A conversation updated by a new message lifts its project.
		addMessage(db, {
			conversationId: inA.id,
			parentId: null,
			role: "user",
			content: [{ type: "text", text: "hi" }],
			now: 400,
		});
		expect(order()).toEqual([
			["a", 400],
			["c", 300],
			["b", 200],
		]);

		// Conversations in the trash do not count.
		const inB = createConversation(db, { projectId: b.id, now: 500 });
		expect(order()[0]).toEqual(["b", 500]);
		db.$client
			.prepare("UPDATE conversations SET deleted_at = 600 WHERE id = ?")
			.run(inB.id);
		expect(order()).toEqual([
			["a", 400],
			["c", 300],
			["b", 200],
		]);

		// Ties are ordered by id, descending.
		createConversation(db, { projectId: c.id, now: 400 });
		expect(listProjects(db).map((p) => p.name)).toEqual(
			[a, c]
				.toSorted((x, y) => (x.id < y.id ? 1 : -1))
				.map((p) => p.name)
				.concat("b"),
		);
	});

	it("count their conversations out of the trash or moved there with them", () => {
		const project = createProject(db, { name: "p", now: 1 });
		const other = createProject(db, { name: "other", now: 1 });
		createConversation(db, { projectId: project.id });
		createConversation(db, { projectId: project.id });
		const alone = createConversation(db, { projectId: project.id });
		softDeleteConversation(db, alone.id);
		createConversation(db, { projectId: other.id });
		createConversation(db);
		expect(requireProject(db, project.id).conversationCount).toBe(2);

		trashProject(db, project.id);
		// Those that restoring the project brings back.
		expect(requireProject(db, project.id).conversationCount).toBe(2);
		expect(requireProject(db, other.id).conversationCount).toBe(1);
	});
});

describe("projects in the trash", () => {
	// A project with a conversation out of the trash, one moved there on its
	// own and a document with chunks.
	function seed() {
		const project = createProject(db, { name: "p", now: 1 });
		const active = createConversation(db, { projectId: project.id, now: 2 });
		const alone = createConversation(db, { projectId: project.id, now: 3 });
		softDeleteConversation(db, alone.id, 50);
		const doc = document(project.id, "notes");
		replaceDocumentChunks(db, doc.id, [
			{ offset: 0, body: "alpha bravo charlie" },
		]);
		return { project, active, alone, doc };
	}

	it("take the conversations out of the trash with them, keeping their documents", () => {
		const { project, active, alone, doc } = seed();
		const other = createProject(db, { name: "other", now: 1 });
		const elsewhere = createConversation(db, { projectId: other.id, now: 4 });
		const outside = createConversation(db, { now: 5 });

		expect(trashProject(db, project.id, 1000)).toEqual([active.id]);

		expect(requireProject(db, project.id)).toMatchObject({
			deletedAt: 1000,
			documentCount: 1,
		});
		expect(getConversation(db, active.id)).toMatchObject({
			deletedAt: 1000,
			deletedWithProject: true,
			projectId: project.id,
		});
		expect(getConversation(db, alone.id)).toMatchObject({
			deletedAt: 50,
			deletedWithProject: false,
			projectId: project.id,
		});
		for (const id of [elsewhere.id, outside.id]) {
			expect(getConversation(db, id)).toMatchObject({
				deletedAt: null,
				deletedWithProject: false,
			});
		}
		expect(requireProjectDocument(db, project.id, doc.id)).toEqual(doc);
		expect(listDocumentChunks(db, doc.id)).toHaveLength(1);
		expect(ftsMatches("bravo")).toHaveLength(1);
		expect(listProjects(db).map((p) => p.id)).toEqual([other.id]);
		expect(listProjects(db, { state: "deleted" }).map((p) => p.id)).toEqual([
			project.id,
		]);

		// Already in the trash: nothing changes.
		expect(trashProject(db, project.id, 2000)).toEqual([]);
		expect(requireProject(db, project.id).deletedAt).toBe(1000);
	});

	it("are restored with the conversations moved to the trash with them", () => {
		const { project, active, alone } = seed();
		const before = requireProject(db, project.id);
		trashProject(db, project.id, 1000);

		const { project: restored, restored: ids } = restoreProject(db, project.id);

		expect(ids).toEqual([active.id]);
		expect(restored).toEqual(before);
		expect(getConversation(db, active.id)).toMatchObject({
			deletedAt: null,
			deletedWithProject: false,
			projectId: project.id,
		});
		expect(getConversation(db, alone.id)).toMatchObject({
			deletedAt: 50,
			deletedWithProject: false,
			projectId: project.id,
		});
		expect(listConversations(db, { state: "deleted" }).items).toEqual([
			expect.objectContaining({ id: alone.id }),
		]);

		// Out of the trash: nothing changes.
		expect(restoreProject(db, project.id)).toEqual({
			project: before,
			restored: [],
		});
	});

	it("are listed by the time they were moved there, newest first", () => {
		const a = createProject(db, { name: "a", now: 1 });
		const b = createProject(db, { name: "b", now: 2 });
		const c = createProject(db, { name: "c", now: 3 });
		const d = createProject(db, { name: "d", now: 4 });
		trashProject(db, b.id, 100);
		trashProject(db, a.id, 300);
		trashProject(db, c.id, 100);
		const deleted = listProjects(db, { state: "deleted" });
		expect(deleted.map((p) => p.name)).toEqual([
			"a",
			...[b, c].toSorted((x, y) => (x.id < y.id ? 1 : -1)).map((p) => p.name),
		]);
		expect(deleted.map((p) => p.deletedAt)).toEqual([300, 100, 100]);
		expect(listProjects(db).map((p) => p.name)).toEqual(["d"]);
		expect(listProjects(db, { state: "active" }).map((p) => p.id)).toEqual([
			d.id,
		]);
	});

	it("and their documents cannot be changed, but can be read", () => {
		const { project, doc } = seed();
		trashProject(db, project.id);
		const deleted = repositoryError("project_deleted");

		expect(() => updateProject(db, project.id, { name: "x" })).toThrow(deleted);
		expect(() => updateProject(db, project.id, {})).toThrow(deleted);
		expect(() => document(project.id, "new")).toThrow(deleted);
		expect(() =>
			updateProjectDocument(db, project.id, doc.id, { name: "x" }),
		).toThrow(deleted);
		expect(() => deleteProjectDocument(db, project.id, doc.id)).toThrow(
			deleted,
		);
		expect(() =>
			replaceDocumentChunks(db, doc.id, [{ offset: 0, body: "x" }]),
		).toThrow(deleted);

		expect(requireProject(db, project.id).name).toBe("p");
		expect(listProjectDocuments(db, project.id)).toEqual([doc]);
		expect(requireProjectDocument(db, project.id, doc.id)).toEqual(doc);
		expect(listDocumentChunks(db, doc.id).map((c) => c.body)).toEqual([
			"alpha bravo charlie",
		]);
	});

	it("are not referred to by conversations, nor have them restored alone", () => {
		const { project, active, alone } = seed();
		const outside = createConversation(db);
		trashProject(db, project.id);
		const invalidReference = repositoryError("invalid_reference");

		expect(() => createConversation(db, { projectId: project.id })).toThrow(
			invalidReference,
		);
		expect(() =>
			updateConversation(db, outside.id, { projectId: project.id }),
		).toThrow(invalidReference);
		expect(getConversation(db, outside.id)?.projectId).toBeNull();

		for (const id of [active.id, alone.id]) {
			const before = getConversation(db, id);
			expect(() => restoreConversation(db, id)).toThrow(
				repositoryError("project_deleted"),
			);
			expect(getConversation(db, id)).toEqual(before);
		}
	});

	it("leave their conversations out of the lists unless the project is asked for", () => {
		const { project, active, alone } = seed();
		const trashed = createConversation(db, { now: 6 });
		softDeleteConversation(db, trashed.id, 60);
		const outside = createConversation(db, { now: 7 });
		trashProject(db, project.id, 100);
		const ids = (options: Parameters<typeof listConversations>[1]) =>
			listConversations(db, options).items.map((c) => c.id);

		expect(ids({ state: "deleted" })).toEqual([trashed.id]);
		expect(ids({ state: "all" })).toEqual([outside.id, trashed.id]);
		expect(ids({})).toEqual([outside.id]);
		expect(ids({ state: "deleted", projectId: project.id })).toEqual([
			active.id,
			alone.id,
		]);
		expect(ids({ state: "all", projectId: project.id })).toEqual([
			alone.id,
			active.id,
		]);
	});

	it("are deleted for good with their documents and conversations", () => {
		const { project, active, alone, doc } = seed();
		const other = createProject(db, { name: "other", now: 1 });
		const kept = createConversation(db, { projectId: other.id });
		const keptDoc = document(other.id, "kept");
		replaceDocumentChunks(db, keptDoc.id, [{ offset: 0, body: "golf hotel" }]);
		const generationIds = [active, alone, kept].map((conversation) => {
			const question = addMessage(db, {
				conversationId: conversation.id,
				parentId: null,
				role: "user",
				content: [{ type: "text", text: "question" }],
			});
			return createGeneration(db, {
				conversationId: conversation.id,
				purpose: "reply",
				settings: { provider: "p", model: "m" },
				providerSnapshot: { type: "openai" },
				inputMessageIds: [question.id],
			}).id;
		});

		expect(() => purgeProject(db, project.id)).toThrow(
			repositoryError("not_deleted"),
		);
		expect(requireProject(db, project.id).deletedAt).toBeNull();

		trashProject(db, project.id);
		const purged = purgeProject(db, project.id);

		expect(purged.conversationIds.toSorted()).toEqual(
			[active.id, alone.id].toSorted(),
		);
		expect(purged.generationIds.toSorted()).toEqual(
			generationIds.slice(0, 2).toSorted(),
		);
		expect(() => requireProject(db, project.id)).toThrow(notFound);
		expect(getConversation(db, active.id)).toBeUndefined();
		expect(getConversation(db, alone.id)).toBeUndefined();
		expect(() => requireProjectDocument(db, project.id, doc.id)).toThrow(
			notFound,
		);
		expect(listDocumentChunks(db, doc.id)).toEqual([]);
		expect(ftsMatches("bravo")).toEqual([]);
		expect(count("messages")).toBe(1);
		expect(count("generations")).toBe(1);
		expect(getConversation(db, kept.id)?.projectId).toBe(other.id);
		expect(ftsMatches("hotel")).toHaveLength(1);
		expect(db.$client.pragma("foreign_key_check")).toEqual([]);
		db.$client
			.prepare(
				"INSERT INTO project_document_fts(project_document_fts, rank) VALUES ('integrity-check', 1)",
			)
			.run();
	});

	it("are deleted for good with a conversation of a chain of 1500 messages", {
		timeout: 15_000,
	}, () => {
		const project = createProject(db, { name: "p" });
		const { id } = createConversation(db, { projectId: project.id });
		let parentId: string | null = null;
		for (let i = 0; i < 1500; i++) {
			parentId = addMessage(db, {
				conversationId: id,
				parentId,
				role: i % 2 === 0 ? "user" : "assistant",
				content: [{ type: "text", text: `m${i}` }],
			}).id;
		}
		trashProject(db, project.id);

		expect(purgeProject(db, project.id).conversationIds).toEqual([id]);
		expect(count("messages")).toBe(0);
		expect(count("conversations")).toBe(0);
	});
});

describe("conversations moved to the trash on their own", () => {
	it("are not marked as moved there with their project", () => {
		const project = createProject(db, { name: "p" });
		const conversation = createConversation(db, { projectId: project.id });
		expect(
			softDeleteConversation(db, conversation.id, 10)?.deletedWithProject,
		).toBe(false);
	});

	it("lose the mark when moved out of their project", () => {
		const project = createProject(db, { name: "p" });
		const conversation = createConversation(db, { projectId: project.id });
		trashProject(db, project.id);
		expect(
			updateConversation(db, conversation.id, { projectId: null }),
		).toMatchObject({ projectId: null, deletedWithProject: false });
		expect(restoreProject(db, project.id).restored).toEqual([]);
		expect(getConversation(db, conversation.id)?.deletedAt).not.toBeNull();
	});
});

describe("project documents", () => {
	it("are created, read, listed by name, updated and deleted", () => {
		const project = createProject(db, { name: "p", now: 1 });
		const b = document(project.id, "b", 10);
		const a = document(project.id, "a", 20);
		expect(b).toMatchObject({
			projectId: project.id,
			name: "b",
			mediaType: "text/markdown",
			fileHash: "hash-b",
			textHash: "hash-b",
			textChars: 5,
			createdAt: 10,
			updatedAt: 10,
		});
		expect(requireProjectDocument(db, project.id, b.id)).toEqual(b);
		expect(listProjectDocuments(db, project.id)).toEqual([a, b]);

		const updated = updateProjectDocument(db, project.id, b.id, {
			name: "c",
			textHash: "new-hash",
			fileHash: "new-hash",
			textChars: 9,
			now: 30,
		});
		expect(updated).toEqual({
			...b,
			name: "c",
			textHash: "new-hash",
			fileHash: "new-hash",
			textChars: 9,
			updatedAt: 30,
		});
		expect(updateProjectDocument(db, project.id, b.id, {})).toEqual(updated);

		deleteProjectDocument(db, project.id, a.id);
		expect(listProjectDocuments(db, project.id)).toEqual([updated]);
	});

	it("are not found outside their project", () => {
		const project = createProject(db, { name: "p" });
		const other = createProject(db, { name: "other" });
		const doc = document(project.id, "d");

		expect(() => requireProjectDocument(db, other.id, doc.id)).toThrow(
			notFound,
		);
		expect(() =>
			updateProjectDocument(db, other.id, doc.id, { name: "x" }),
		).toThrow(notFound);
		expect(() => updateProjectDocument(db, other.id, doc.id, {})).toThrow(
			notFound,
		);
		expect(() => deleteProjectDocument(db, other.id, doc.id)).toThrow(notFound);
		expect(requireProjectDocument(db, project.id, doc.id).name).toBe("d");
		expect(() => listProjectDocuments(db, "missing")).toThrow(notFound);
		expect(() => document("missing", "d")).toThrow(notFound);
		expect(() => replaceDocumentChunks(db, "missing", [])).toThrow(notFound);
	});

	it("keep project_document_fts in step with their chunks", () => {
		const project = createProject(db, { name: "p" });
		const doc = document(project.id, "d");
		replaceDocumentChunks(db, doc.id, [
			{ offset: 0, body: "最初のチャンクです" },
			{ offset: 9, body: "second chunk text" },
		]);
		const chunks = listDocumentChunks(db, doc.id);
		expect(chunks.map((c) => [c.offset, c.body])).toEqual([
			[0, "最初のチャンクです"],
			[9, "second chunk text"],
		]);
		expect(ftsMatches("チャンク")).toEqual([chunks[0]?.id]);
		expect(ftsMatches("chunk text")).toEqual([chunks[1]?.id]);

		replaceDocumentChunks(db, doc.id, [{ offset: 0, body: "replaced body" }]);
		expect(ftsMatches("チャンク")).toEqual([]);
		expect(ftsMatches("chunk text")).toEqual([]);
		expect(ftsMatches("replaced")).toHaveLength(1);

		db.$client
			.prepare("UPDATE project_document_chunks SET body = 'edited row'")
			.run();
		expect(ftsMatches("replaced")).toEqual([]);
		expect(ftsMatches("edited")).toHaveLength(1);

		deleteProjectDocument(db, project.id, doc.id);
		expect(listDocumentChunks(db, doc.id)).toEqual([]);
		expect(ftsMatches("edited")).toEqual([]);
		expect(
			db.$client
				.prepare("SELECT count(*) FROM project_document_fts")
				.pluck()
				.get(),
		).toBe(0);
		db.$client
			.prepare(
				"INSERT INTO project_document_fts(project_document_fts, rank) VALUES ('integrity-check', 1)",
			)
			.run();
	});
});
