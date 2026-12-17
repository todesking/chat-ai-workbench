import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation, getConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { addMessage } from "./messages.ts";
import {
	createProject,
	createProjectDocument,
	deleteProject,
	deleteProjectDocument,
	getProject,
	getProjectDocument,
	listDocumentChunks,
	listProjectDocuments,
	listProjects,
	replaceDocumentChunks,
	updateProject,
	updateProjectDocument,
} from "./projects.ts";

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
		expect(getProject(db, created.id)).toEqual({
			...created,
			lastActivityAt: 100,
			documentCount: 0,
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
				...getProject(db, created.id),
				lastActivityAt: 100,
				documentCount: 2,
			},
		]);
	});

	it("are not found when they do not exist", () => {
		expect(() => getProject(db, "missing")).toThrow(notFound);
		expect(() => updateProject(db, "missing", { name: "x" })).toThrow(notFound);
		expect(() => updateProject(db, "missing", {})).toThrow(notFound);
		expect(() => deleteProject(db, "missing")).toThrow(notFound);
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

	it("are deleted with their documents, their conversations moved to the trash", () => {
		const project = createProject(db, { name: "p", now: 1 });
		const other = createProject(db, { name: "other", now: 1 });
		const active = createConversation(db, { projectId: project.id, now: 2 });
		const trashed = createConversation(db, { projectId: project.id, now: 3 });
		db.$client
			.prepare("UPDATE conversations SET deleted_at = 50 WHERE id = ?")
			.run(trashed.id);
		const elsewhere = createConversation(db, { projectId: other.id, now: 4 });
		const outside = createConversation(db, { now: 5 });
		const doc = document(project.id, "notes");
		replaceDocumentChunks(db, doc.id, [
			{ offset: 0, body: "alpha bravo charlie" },
			{ offset: 19, body: "delta echo foxtrot" },
		]);
		const kept = document(other.id, "kept");
		replaceDocumentChunks(db, kept.id, [{ offset: 0, body: "golf hotel" }]);

		expect(deleteProject(db, project.id, 1000)).toEqual([active.id]);

		expect(getConversation(db, active.id)).toMatchObject({
			deletedAt: 1000,
			projectId: null,
		});
		expect(getConversation(db, trashed.id)).toMatchObject({
			deletedAt: 50,
			projectId: null,
		});
		expect(getConversation(db, elsewhere.id)).toMatchObject({
			deletedAt: null,
			projectId: other.id,
		});
		expect(getConversation(db, outside.id)).toMatchObject({
			deletedAt: null,
			projectId: null,
		});
		expect(() => getProject(db, project.id)).toThrow(notFound);
		expect(() => getProjectDocument(db, project.id, doc.id)).toThrow(notFound);
		expect(listDocumentChunks(db, doc.id)).toEqual([]);
		expect(ftsMatches("bravo")).toEqual([]);
		expect(ftsMatches("hotel")).toHaveLength(1);
		expect(listProjects(db).map((p) => p.id)).toEqual([other.id]);
		db.$client
			.prepare(
				"INSERT INTO project_document_fts(project_document_fts, rank) VALUES ('integrity-check', 1)",
			)
			.run();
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
		expect(getProjectDocument(db, project.id, b.id)).toEqual(b);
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

		expect(() => getProjectDocument(db, other.id, doc.id)).toThrow(notFound);
		expect(() =>
			updateProjectDocument(db, other.id, doc.id, { name: "x" }),
		).toThrow(notFound);
		expect(() => updateProjectDocument(db, other.id, doc.id, {})).toThrow(
			notFound,
		);
		expect(() => deleteProjectDocument(db, other.id, doc.id)).toThrow(notFound);
		expect(getProjectDocument(db, project.id, doc.id).name).toBe("d");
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
