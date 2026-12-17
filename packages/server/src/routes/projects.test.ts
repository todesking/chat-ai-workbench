import {
	type AppEvent,
	ConversationDetailSchema,
	ConversationPageSchema,
	ConversationSchema,
	createConversation,
	createProject,
	getBlob,
	PostMessagesResultSchema,
	ProjectDocumentDetailSchema,
	ProjectDocumentListSchema,
	ProjectDocumentSchema,
	ProjectListSchema,
	ProjectSchema,
	softDeleteConversation,
} from "@caw/core";
import { pdfBytes } from "@caw/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	type FollowedEvents,
	followEvents,
	type TestContext,
} from "../test-helpers.ts";
import { UPLOAD_MAX_BYTES } from "./projects.ts";

let t: TestContext;
let events: FollowedEvents;

beforeEach(async () => {
	t = createTestContext({ answerTitles: false });
	events = await followEvents(t);
});

afterEach(async () => {
	await t.close();
});

function projectEvent(projectId: string): AppEvent {
	return { type: "project", projectId };
}

function conversationEvent(id: string): AppEvent {
	return { type: "conversation", id, detail: true };
}

async function newProject(body: Record<string, unknown> = { name: "Plan" }) {
	return expectJson(t.json("POST", "/api/projects", body), 201, ProjectSchema);
}

async function newDocument(
	projectId: string,
	body: Record<string, unknown> = { name: "notes.md", text: "# Notes" },
) {
	return expectJson(
		t.json("POST", `/api/projects/${projectId}/documents`, body),
		201,
		ProjectDocumentSchema,
	);
}

function upload(projectId: string, file: Blob | string, name = "file") {
	const form = new FormData();
	if (typeof file === "string") form.append("file", file);
	else form.append("file", file, name);
	return t.request(`/api/projects/${projectId}/documents/upload`, {
		method: "POST",
		body: form,
	});
}

const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe("projects", () => {
	it("creates, gets, lists, updates and deletes a project", async () => {
		const created = await newProject({
			name: "  Plan  ",
			presetId: "preset-1",
			instructions: "Answer in Japanese",
		});
		expect(created).toEqual({
			id: expect.any(String),
			name: "Plan",
			presetId: "preset-1",
			instructions: "Answer in Japanese",
			createdAt: expect.any(Number),
			updatedAt: created.createdAt,
			lastActivityAt: created.createdAt,
			documentCount: 0,
		});
		expect(await events.received()).toEqual([projectEvent(created.id)]);

		expect(
			await expectJson(
				t.request(`/api/projects/${created.id}`),
				200,
				ProjectSchema,
			),
		).toEqual(created);

		const updated = await expectJson(
			t.json("PATCH", `/api/projects/${created.id}`, {
				name: "Renamed",
				presetId: null,
			}),
			200,
			ProjectSchema,
		);
		expect(updated).toMatchObject({
			id: created.id,
			name: "Renamed",
			presetId: null,
			instructions: "Answer in Japanese",
		});
		expect(await events.received()).toEqual([projectEvent(created.id)]);

		const cleared = await expectJson(
			t.json("PATCH", `/api/projects/${created.id}`, { instructions: null }),
			200,
			ProjectSchema,
		);
		expect(cleared.instructions).toBeNull();
		expect(cleared.name).toBe("Renamed");

		const list = await expectJson(
			t.request("/api/projects"),
			200,
			ProjectListSchema,
		);
		expect(list.items).toEqual([cleared]);
		await events.received();

		const res = await t.request(`/api/projects/${created.id}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
		expect(await events.received()).toEqual([projectEvent(created.id)]);
		await expectError(
			t.request(`/api/projects/${created.id}`),
			404,
			"not_found",
		);
		expect(
			(await expectJson(t.request("/api/projects"), 200, ProjectListSchema))
				.items,
		).toEqual([]);
	});

	it("lists projects by their newest conversation activity", async () => {
		const older = createProject(t.db, { name: "older", now: 1 });
		const newer = createProject(t.db, { name: "newer", now: 2 });
		const empty = createProject(t.db, { name: "empty", now: 3 });
		createConversation(t.db, { projectId: older.id, now: 10 });
		createConversation(t.db, { projectId: newer.id, now: 5 });
		const trashed = createConversation(t.db, { projectId: newer.id, now: 20 });
		softDeleteConversation(t.db, trashed.id);

		const list = await expectJson(
			t.request("/api/projects"),
			200,
			ProjectListSchema,
		);
		expect(
			list.items.map((p) => [p.name, p.lastActivityAt, p.documentCount]),
		).toEqual([
			["older", 10, 0],
			["newer", 5, 0],
			["empty", 3, 0],
		]);
		expect(ids(list.items)).toEqual([older.id, newer.id, empty.id]);
	});

	it("refuses empty names", async () => {
		for (const name of ["", "   "]) {
			await expectError(
				t.json("POST", "/api/projects", { name }),
				400,
				"validation_error",
			);
		}
		await expectError(
			t.json("POST", "/api/projects", {}),
			400,
			"validation_error",
		);
		const project = await newProject();
		await events.received();
		for (const name of ["", " ", null]) {
			await expectError(
				t.json("PATCH", `/api/projects/${project.id}`, { name }),
				400,
				"validation_error",
			);
		}
		expect(
			(await expectJson(t.request("/api/projects"), 200, ProjectListSchema))
				.items,
		).toEqual([project]);
		expect(await events.received()).toEqual([]);
	});

	it("saves a preset that does not exist, which fails when resolved", async () => {
		const project = await newProject({ name: "p", presetId: "missing" });
		expect(project.presetId).toBe("missing");
		const conversation = await expectJson(
			t.json("POST", "/api/conversations", { projectId: project.id }),
			201,
			ConversationSchema,
		);
		await expectError(
			t.request(
				`/api/conversations/${conversation.id}/effective-settings?parentId=`,
			),
			409,
			"settings_not_configured",
		);

		const other = await newProject({ name: "q" });
		const updated = await expectJson(
			t.json("PATCH", `/api/projects/${other.id}`, { presetId: "gone" }),
			200,
			ProjectSchema,
		);
		expect(updated.presetId).toBe("gone");
	});

	it("returns 404 for a project that does not exist", async () => {
		await expectError(t.request("/api/projects/missing"), 404, "not_found");
		await expectError(
			t.json("PATCH", "/api/projects/missing", { name: "x" }),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/projects/missing", { method: "DELETE" }),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/projects/missing/documents"),
			404,
			"not_found",
		);
		await expectError(
			t.json("POST", "/api/projects/missing/documents", {
				name: "a",
				text: "b",
			}),
			404,
			"not_found",
		);
		await expectError(
			upload("missing", new Blob(["text"], { type: "text/plain" }), "a.txt"),
			404,
			"not_found",
		);
		expect(await events.received()).toEqual([]);
	});

	it("deletes the documents and moves the conversations to the trash", async () => {
		const project = await newProject();
		const document = await newDocument(project.id, {
			name: "notes.md",
			text: "unique project text",
		});
		const inside = createConversation(t.db, { projectId: project.id });
		const alreadyTrashed = createConversation(t.db, {
			projectId: project.id,
		});
		softDeleteConversation(t.db, alreadyTrashed.id);
		const outside = createConversation(t.db, {});
		await events.received();

		const res = await t.request(`/api/projects/${project.id}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
		expect(await events.received()).toEqual([
			conversationEvent(inside.id),
			projectEvent(project.id),
		]);

		const moved = await expectJson(
			t.request(`/api/conversations/${inside.id}`),
			200,
			ConversationDetailSchema,
		);
		expect(moved.deletedAt).toEqual(expect.any(Number));
		expect(moved.projectId).toBeNull();
		const trash = await expectJson(
			t.request("/api/conversations?state=deleted"),
			200,
			ConversationPageSchema,
		);
		expect(ids(trash.items).sort()).toEqual(
			[inside.id, alreadyTrashed.id].sort(),
		);
		const active = await expectJson(
			t.request("/api/conversations"),
			200,
			ConversationPageSchema,
		);
		expect(ids(active.items)).toEqual([outside.id]);

		await expectError(
			t.request(`/api/projects/${project.id}/documents/${document.id}`),
			404,
			"not_found",
		);
		expect(getBlob(t.db, document.fileHash)).toBeUndefined();
	});

	it("leaves the running replies of its conversations alone", async () => {
		const project = await newProject();
		const conversation = createConversation(t.db, {
			title: "Chat",
			projectId: project.id,
		});
		const posted = await expectJson(
			t.json("POST", `/api/conversations/${conversation.id}/messages`, {
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "hi" }] },
				generate: {},
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await t.nextStream();

		const res = await t.request(`/api/projects/${project.id}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
		expect(stream.request.signal?.aborted).toBe(false);
		stream.text("hello");
		stream.finish();
		await t.runner.idle();

		const detail = await expectJson(
			t.request(`/api/conversations/${conversation.id}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.deletedAt).toEqual(expect.any(Number));
		expect(
			detail.messages.find((m) => m.id === posted.generation?.messageId),
		).toMatchObject({
			content: [{ type: "text", text: "hello" }],
			generation: { status: "complete" },
		});
	});
});

describe("text documents", () => {
	it("creates, gets, lists, updates and deletes a document", async () => {
		const project = await newProject();
		await events.received();

		const created = await newDocument(project.id, {
			name: " notes.md ",
			text: "# Notes\n\nhello",
		});
		expect(created).toEqual({
			id: expect.any(String),
			projectId: project.id,
			name: "notes.md",
			mediaType: "text/markdown",
			fileHash: expect.any(String),
			textHash: created.fileHash,
			chars: 14,
			editable: true,
			createdAt: expect.any(Number),
			updatedAt: created.createdAt,
		});
		expect(await events.received()).toEqual([projectEvent(project.id)]);
		const plain = await newDocument(project.id, {
			name: "a.txt",
			text: "plain",
			mediaType: "text/plain",
		});
		expect(plain.mediaType).toBe("text/plain");
		await events.received();

		const list = await expectJson(
			t.request(`/api/projects/${project.id}/documents`),
			200,
			ProjectDocumentListSchema,
		);
		expect(list.items).toEqual([plain, created]);
		const counted = await expectJson(
			t.request(`/api/projects/${project.id}`),
			200,
			ProjectSchema,
		);
		expect(counted.documentCount).toBe(2);

		const fetched = await expectJson(
			t.request(`/api/projects/${project.id}/documents/${created.id}`),
			200,
			ProjectDocumentDetailSchema,
		);
		expect(fetched).toEqual({ ...created, text: "# Notes\n\nhello" });

		const renamed = await expectJson(
			t.json("PATCH", `/api/projects/${project.id}/documents/${created.id}`, {
				name: "renamed.md",
			}),
			200,
			ProjectDocumentSchema,
		);
		expect(renamed).toMatchObject({
			name: "renamed.md",
			fileHash: created.fileHash,
		});
		expect(await events.received()).toEqual([projectEvent(project.id)]);

		const rewritten = await expectJson(
			t.json("PATCH", `/api/projects/${project.id}/documents/${created.id}`, {
				name: "both.md",
				text: "new text",
			}),
			200,
			ProjectDocumentSchema,
		);
		expect(rewritten).toMatchObject({ name: "both.md", chars: 8 });
		expect(rewritten.fileHash).not.toBe(created.fileHash);
		expect(rewritten.textHash).toBe(rewritten.fileHash);
		expect(await events.received()).toEqual([projectEvent(project.id)]);
		expect(
			(
				await expectJson(
					t.request(`/api/projects/${project.id}/documents/${created.id}`),
					200,
					ProjectDocumentDetailSchema,
				)
			).text,
		).toBe("new text");

		const res = await t.request(
			`/api/projects/${project.id}/documents/${created.id}`,
			{ method: "DELETE" },
		);
		expect(res.status).toBe(204);
		expect(await events.received()).toEqual([projectEvent(project.id)]);
		await expectError(
			t.request(`/api/projects/${project.id}/documents/${created.id}`),
			404,
			"not_found",
		);
		expect(getBlob(t.db, rewritten.fileHash)).toBeUndefined();
		expect(
			ids(
				(
					await expectJson(
						t.request(`/api/projects/${project.id}/documents`),
						200,
						ProjectDocumentListSchema,
					)
				).items,
			),
		).toEqual([plain.id]);
	});

	it("deletes the old blob after the text is replaced", async () => {
		const project = await newProject();
		const created = await newDocument(project.id, {
			name: "a.md",
			text: "old text",
		});
		expect(getBlob(t.db, created.fileHash)).toBeDefined();
		const updated = await expectJson(
			t.json("PATCH", `/api/projects/${project.id}/documents/${created.id}`, {
				text: "new text",
			}),
			200,
			ProjectDocumentSchema,
		);
		expect(getBlob(t.db, created.fileHash)).toBeUndefined();
		expect(getBlob(t.db, updated.fileHash)).toBeDefined();
		const blob = await t.request(`/api/blobs/${updated.fileHash}`);
		expect(await blob.text()).toBe("new text");
	});

	it("refuses media types other than text and empty names", async () => {
		const project = await newProject();
		await events.received();
		await expectError(
			t.json("POST", `/api/projects/${project.id}/documents`, {
				name: "a.pdf",
				text: "x",
				mediaType: "application/pdf",
			}),
			415,
			"unsupported_media_type",
		);
		await expectError(
			t.json("POST", `/api/projects/${project.id}/documents`, {
				name: " ",
				text: "x",
			}),
			400,
			"validation_error",
		);
		const document = await newDocument(project.id);
		await events.received();
		await expectError(
			t.json("PATCH", `/api/projects/${project.id}/documents/${document.id}`, {
				name: "",
			}),
			400,
			"validation_error",
		);
		expect(await events.received()).toEqual([]);
	});

	it("refuses text over 5 MB", async () => {
		const project = await newProject();
		const document = await newDocument(project.id);
		await events.received();
		const large = "a".repeat(5 * 1024 * 1024 + 1);
		await expectError(
			t.json("POST", `/api/projects/${project.id}/documents`, {
				name: "big.md",
				text: large,
			}),
			413,
			"document_too_large",
		);
		await expectError(
			t.json("PATCH", `/api/projects/${project.id}/documents/${document.id}`, {
				text: large,
			}),
			413,
			"document_too_large",
		);
		expect(await events.received()).toEqual([]);
	});

	it("does not find the documents of another project", async () => {
		const project = await newProject();
		const other = await newProject({ name: "other" });
		const document = await newDocument(other.id);
		await events.received();
		const path = `/api/projects/${project.id}/documents/${document.id}`;
		await expectError(t.request(path), 404, "not_found");
		await expectError(
			t.json("PATCH", path, { name: "x", text: "y" }),
			404,
			"not_found",
		);
		await expectError(t.request(path, { method: "DELETE" }), 404, "not_found");
		expect(await events.received()).toEqual([]);
		const kept = await expectJson(
			t.request(`/api/projects/${other.id}/documents/${document.id}`),
			200,
			ProjectDocumentDetailSchema,
		);
		expect(kept).toMatchObject({ name: "notes.md", text: "# Notes" });
	});
});

describe("POST /api/projects/{id}/documents/upload", () => {
	it("uploads a text file", async () => {
		const project = await newProject();
		await events.received();
		const document = await expectJson(
			upload(
				project.id,
				new Blob(["\uFEFFhello, world"], { type: "text/plain" }),
				"hello.txt",
			),
			201,
			ProjectDocumentSchema,
		);
		expect(document).toMatchObject({
			name: "hello.txt",
			mediaType: "text/plain",
			chars: 12,
			editable: true,
		});
		expect(await events.received()).toEqual([projectEvent(project.id)]);
		const fetched = await expectJson(
			t.request(`/api/projects/${project.id}/documents/${document.id}`),
			200,
			ProjectDocumentDetailSchema,
		);
		expect(fetched.text).toBe("hello, world");
	});

	it("takes the media type from the extension without a Content-Type", async () => {
		const project = await newProject();
		const document = await expectJson(
			upload(project.id, new Blob(["# Title"]), "notes.md"),
			201,
			ProjectDocumentSchema,
		);
		expect(document.mediaType).toBe("text/markdown");
	});

	it("cuts long file names to the length of a document name", async () => {
		const project = await newProject();
		const document = await expectJson(
			upload(
				project.id,
				new Blob(["x"], { type: "text/plain" }),
				`${"a".repeat(254)}😀.txt`,
			),
			201,
			ProjectDocumentSchema,
		);
		expect(document.name).toBe("a".repeat(254));
	});

	it("uploads a PDF, whose text cannot be changed", async () => {
		const project = await newProject();
		await events.received();
		const pdf = pdfBytes({ pages: [["Quarterly report"], ["Second page"]] });
		const document = await expectJson(
			upload(
				project.id,
				new Blob([pdf], { type: "application/pdf" }),
				"report.pdf",
			),
			201,
			ProjectDocumentSchema,
		);
		expect(document).toMatchObject({
			name: "report.pdf",
			mediaType: "application/pdf",
			editable: false,
		});
		expect(document.textHash).not.toBe(document.fileHash);
		expect(await events.received()).toEqual([projectEvent(project.id)]);

		const fetched = await expectJson(
			t.request(`/api/projects/${project.id}/documents/${document.id}`),
			200,
			ProjectDocumentDetailSchema,
		);
		expect(fetched.text).toContain("Quarterly report");
		expect(fetched.text).toContain("Second page");
		expect(fetched.chars).toBe(Array.from(fetched.text).length);
		const file = await t.request(`/api/blobs/${document.fileHash}`);
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdf);

		await expectError(
			t.json("PATCH", `/api/projects/${project.id}/documents/${document.id}`, {
				name: "renamed.pdf",
				text: "changed",
			}),
			409,
			"document_not_editable",
		);
		expect(await events.received()).toEqual([]);
		const unchanged = await expectJson(
			t.request(`/api/projects/${project.id}/documents/${document.id}`),
			200,
			ProjectDocumentDetailSchema,
		);
		expect(unchanged).toEqual(fetched);

		const renamed = await expectJson(
			t.json("PATCH", `/api/projects/${project.id}/documents/${document.id}`, {
				name: "renamed.pdf",
			}),
			200,
			ProjectDocumentSchema,
		);
		expect(renamed.name).toBe("renamed.pdf");
	});

	it("refuses unsupported formats and unreadable files", async () => {
		const project = await newProject();
		await events.received();
		await expectError(
			upload(
				project.id,
				new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {
					type: "image/png",
				}),
				"image.png",
			),
			415,
			"unsupported_media_type",
		);
		await expectError(
			upload(project.id, new Blob(["data"]), "archive.bin"),
			415,
			"unsupported_media_type",
		);
		await expectError(
			upload(
				project.id,
				new Blob(["not a pdf"], { type: "application/pdf" }),
				"broken.pdf",
			),
			400,
			"invalid_document",
		);
		await expectError(
			upload(
				project.id,
				new Blob([new Uint8Array([0xff, 0xfe, 0x41])], { type: "text/plain" }),
				"bad.txt",
			),
			400,
			"invalid_document",
		);
		expect(await events.received()).toEqual([]);
		const list = await expectJson(
			t.request(`/api/projects/${project.id}/documents`),
			200,
			ProjectDocumentListSchema,
		);
		expect(list.items).toEqual([]);
	});

	it("refuses files over the size limits", async () => {
		const project = await newProject();
		await events.received();
		await expectError(
			upload(
				project.id,
				new Blob([new Uint8Array(5 * 1024 * 1024 + 1).fill(0x61)], {
					type: "text/plain",
				}),
				"big.txt",
			),
			413,
			"document_too_large",
		);
		// Refused while reading the request, before the form is parsed.
		const streamed = await expectError(
			upload(
				project.id,
				new Blob([new Uint8Array(UPLOAD_MAX_BYTES + 1)], {
					type: "application/pdf",
				}),
				"huge.pdf",
			),
			413,
			"document_too_large",
		);
		expect(streamed.message).toMatch(/^The request exceeds/);
		// Refused from its Content-Length, without reading it.
		const declared = await expectError(
			t.request(`/api/projects/${project.id}/documents/upload`, {
				method: "POST",
				headers: {
					"content-type": "multipart/form-data; boundary=x",
					"content-length": String(UPLOAD_MAX_BYTES + 1),
				},
				body: "--x--",
			}),
			413,
			"document_too_large",
		);
		expect(declared.message).toMatch(/^The request exceeds/);
		expect(await events.received()).toEqual([]);
	});

	it("refuses requests without a file", async () => {
		const project = await newProject();
		await events.received();
		await expectError(
			t.request(`/api/projects/${project.id}/documents/upload`, {
				method: "POST",
				body: new FormData(),
			}),
			400,
			"bad_request",
		);
		await expectError(upload(project.id, "just text"), 400, "bad_request");
		await expectError(
			t.json("POST", `/api/projects/${project.id}/documents/upload`, {
				file: "x",
			}),
			415,
			"unsupported_media_type",
		);
		expect(await events.received()).toEqual([]);
	});
});

describe("conversations in projects", () => {
	it("tells about conversations created in, moved into and out of a project", async () => {
		const project = await newProject();
		await events.received();
		const created = await expectJson(
			t.json("POST", "/api/conversations", { projectId: project.id }),
			201,
			ConversationSchema,
		);
		expect(created.projectId).toBe(project.id);
		expect(await events.received()).toEqual([conversationEvent(created.id)]);

		const other = await newProject({ name: "other" });
		await events.received();
		const moved = await expectJson(
			t.json("PATCH", `/api/conversations/${created.id}`, {
				projectId: other.id,
			}),
			200,
			ConversationSchema,
		);
		expect(moved.projectId).toBe(other.id);
		expect(await events.received()).toEqual([conversationEvent(created.id)]);

		const out = await expectJson(
			t.json("PATCH", `/api/conversations/${created.id}`, { projectId: null }),
			200,
			ConversationSchema,
		);
		expect(out.projectId).toBeNull();
		expect(await events.received()).toEqual([conversationEvent(created.id)]);

		await expectError(
			t.json("PATCH", `/api/conversations/${created.id}`, {
				projectId: "missing",
			}),
			400,
			"invalid_reference",
		);
		await expectError(
			t.json("POST", "/api/conversations", { projectId: "missing" }),
			400,
			"invalid_reference",
		);
		expect(await events.received()).toEqual([]);
	});

	it("lists the conversations of a project with ?projectId=", async () => {
		const project = createProject(t.db, { name: "p" });
		const other = createProject(t.db, { name: "q" });
		const [a, b, c] = [1, 2, 3].map(
			(now) => createConversation(t.db, { projectId: project.id, now }).id,
		);
		createConversation(t.db, { projectId: other.id, now: 4 });
		createConversation(t.db, { now: 5 });
		if (b !== undefined) softDeleteConversation(t.db, b);

		const page1 = await expectJson(
			t.request(`/api/conversations?projectId=${project.id}&limit=1`),
			200,
			ConversationPageSchema,
		);
		expect(ids(page1.items)).toEqual([c]);
		expect(page1.items[0]?.projectId).toBe(project.id);
		const page2 = await expectJson(
			t.request(
				`/api/conversations?projectId=${project.id}&limit=1&cursor=${page1.nextCursor}`,
			),
			200,
			ConversationPageSchema,
		);
		expect(ids(page2.items)).toEqual([a]);
		expect(page2.nextCursor).toBeNull();

		const deleted = await expectJson(
			t.request(`/api/conversations?projectId=${project.id}&state=deleted`),
			200,
			ConversationPageSchema,
		);
		expect(ids(deleted.items)).toEqual([b]);
		const all = await expectJson(
			t.request(`/api/conversations?projectId=${project.id}&state=all`),
			200,
			ConversationPageSchema,
		);
		expect(ids(all.items)).toEqual([c, b, a]);

		await expectError(
			t.request(`/api/conversations?limit=1&cursor=${page1.nextCursor}`),
			400,
			"invalid_cursor",
		);
		await expectError(
			t.request(
				`/api/conversations?projectId=${other.id}&limit=1&cursor=${page1.nextCursor}`,
			),
			400,
			"invalid_cursor",
		);
		const none = await expectJson(
			t.request("/api/conversations?projectId=missing"),
			200,
			ConversationPageSchema,
		);
		expect(none.items).toEqual([]);
	});
});
