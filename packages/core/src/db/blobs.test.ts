import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessageContent } from "../shared/content.ts";
import { deleteUnreferencedBlobs, getBlob, putBlob } from "./blobs.ts";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { createGeneration, updateGeneration } from "./generations.ts";
import { addMessage } from "./messages.ts";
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

	it("deletes every blob when nothing refers to them", () => {
		blob("a");
		blob("b");
		expect(deleteUnreferencedBlobs(db)).toBe(2);
		expect(deleteUnreferencedBlobs(db)).toBe(0);
	});
});
