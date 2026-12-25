import type { MessageContent } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	deleteUnreferencedBlobs,
	getBlob,
	hasBlob,
	putBlob,
	UPLOADED_BLOB_GRACE_MS,
} from "./blobs.ts";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { createGeneration, updateGeneration } from "./generations.ts";
import { addMessage } from "./messages.ts";
import {
	createProject,
	createProjectDocument,
	deleteProjectDocument,
	trashProject,
} from "./projects.ts";
import { purgeProject } from "./purge.ts";
import { putToolCache } from "./tool-cache.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

function blob(text: string): string {
	return putBlob(db, {
		data: new TextEncoder().encode(text),
		mediaType: "text/plain",
	});
}

function toolResult(body: string, raw: string): MessageContent {
	return [
		{
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "web_fetch",
			isError: false,
			output: { blobHash: null, nested: { blobHash: 1 } },
			body: { blobHash: body, mediaType: "text/plain" },
			raw: { blobHash: raw, mediaType: "text/html" },
		},
	];
}

describe("deleteUnreferencedBlobs", () => {
	it("keeps the blobs that messages or generation outputs refer to", () => {
		const file = blob("file");
		const body = blob("body");
		const raw = blob("raw");
		const outputBody = blob("output body");
		const outputRaw = blob("output raw");
		const cached = blob("cached");
		const unused = blob("unused");
		const { id: conversationId } = createConversation(db);
		addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: [
				{ type: "text", text: `"blobHash": "${unused}"` },
				{ type: "file", blobHash: file, mediaType: "text/plain" },
			],
		});
		addMessage(db, {
			conversationId,
			parentId: null,
			role: "assistant",
			content: toolResult(body, raw),
		});
		const generation = createGeneration(db, {
			conversationId,
			purpose: "reply",
			settings: { provider: "p", model: "m" },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [],
		});
		updateGeneration(db, generation.id, {
			output: toolResult(outputBody, outputRaw),
		});
		putToolCache(
			db,
			"web_fetch",
			"https://example.com/",
			{ rawBlobHash: cached, blobHash: cached },
			1,
		);

		expect(deleteUnreferencedBlobs(db)).toBe(2);

		for (const hash of [file, body, raw, outputBody, outputRaw]) {
			expect(getBlob(db, hash)).toBeDefined();
		}
		expect(getBlob(db, cached)).toBeUndefined();
		expect(getBlob(db, unused)).toBeUndefined();
	});

	it("keeps the files and texts of project documents until they are deleted", () => {
		const text = blob("text document");
		const pdf = blob("%PDF");
		const extracted = blob("extracted");
		const unused = blob("unused");
		const project = createProject(db, { name: "p" });
		const other = createProject(db, { name: "other" });
		const textDocument = createProjectDocument(db, {
			projectId: project.id,
			name: "notes.md",
			mediaType: "text/markdown",
			fileHash: text,
			textHash: text,
			textChars: 13,
		});
		createProjectDocument(db, {
			projectId: other.id,
			name: "paper.pdf",
			mediaType: "application/pdf",
			fileHash: pdf,
			textHash: extracted,
			textChars: 9,
		});

		expect(deleteUnreferencedBlobs(db)).toBe(1);
		for (const hash of [text, pdf, extracted]) {
			expect(getBlob(db, hash)).toBeDefined();
		}
		expect(getBlob(db, unused)).toBeUndefined();

		deleteProjectDocument(db, project.id, textDocument.id);
		expect(deleteUnreferencedBlobs(db)).toBe(1);
		expect(getBlob(db, text)).toBeUndefined();

		// A project in the trash keeps its documents.
		trashProject(db, other.id);
		expect(deleteUnreferencedBlobs(db)).toBe(0);
		purgeProject(db, other.id);
		expect(deleteUnreferencedBlobs(db)).toBe(2);
		expect(getBlob(db, pdf)).toBeUndefined();
		expect(getBlob(db, extracted)).toBeUndefined();
	});

	it("deletes every blob when nothing refers to them", () => {
		blob("a");
		blob("b");
		expect(deleteUnreferencedBlobs(db)).toBe(2);
		expect(deleteUnreferencedBlobs(db)).toBe(0);
	});

	it("keeps an uploaded blob for the grace period after its last upload", () => {
		const data = new TextEncoder().encode("upload");
		const now = 1_000_000_000_000;
		const hash = putBlob(db, {
			data,
			mediaType: "text/plain",
			uploadedAt: now,
		});
		const later = now + UPLOADED_BLOB_GRACE_MS;
		expect(deleteUnreferencedBlobs(db, { now: later - 1 })).toBe(0);
		// Uploading the same bytes again starts the period again.
		putBlob(db, { data, mediaType: "text/plain", uploadedAt: later - 1 });
		expect(deleteUnreferencedBlobs(db, { now: later })).toBe(0);
		// Storing them otherwise does not.
		putBlob(db, { data, mediaType: "text/plain" });
		expect(getBlob(db, hash)?.uploadedAt).toBe(later - 1);
		expect(
			deleteUnreferencedBlobs(db, { now: later - 1 + UPLOADED_BLOB_GRACE_MS }),
		).toBe(1);
		expect(hasBlob(db, hash)).toBe(false);
	});
});

describe("hasBlob", () => {
	it("tells whether a blob is stored", () => {
		const hash = blob("stored");
		expect(hasBlob(db, hash)).toBe(true);
		expect(hasBlob(db, "0".repeat(64))).toBe(false);
	});
});
