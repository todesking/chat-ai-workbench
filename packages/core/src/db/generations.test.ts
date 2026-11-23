import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob, putBlob } from "./blobs.ts";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import {
	createGeneration,
	getGeneration,
	getGenerationRaw,
	getGenerations,
	saveGenerationRaw,
	updateGeneration,
} from "./generations.ts";

let db: Db;
let conversationId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	conversationId = createConversation(db, { now: 1 }).id;
});

afterEach(() => {
	db.$client.close();
});

function create() {
	return createGeneration(db, {
		conversationId,
		purpose: "reply",
		settings: {
			provider: "local",
			model: "m1",
			presetId: "fast",
			params: { temperature: 0.5 },
		},
		providerSnapshot: { type: "openai-compatible", baseURL: "http://x/v1" },
		inputMessageIds: ["a", "b"],
		now: 100,
	});
}

describe("generations", () => {
	it("creates a running generation derived from the settings snapshot", () => {
		const generation = create();
		expect(generation).toMatchObject({
			conversationId,
			purpose: "reply",
			presetId: "fast",
			provider: "local",
			modelId: "m1",
			status: "running",
			startedAt: 100,
			finishedAt: null,
			usage: null,
			attempts: [],
			inputMessageIds: ["a", "b"],
			providerSnapshot: { type: "openai-compatible", baseURL: "http://x/v1" },
		});
		expect(getGeneration(db, generation.id)).toEqual(generation);
		expect(getGeneration(db, "missing")).toBeUndefined();
	});

	it("updates status, usage, finish reason, error, attempts and finish time", () => {
		const generation = create();
		const updated = updateGeneration(db, generation.id, {
			status: "error",
			usage: { inputTokens: 3, outputTokens: 5 },
			finishReason: "stop",
			error: "boom",
			attempts: [
				{ startedAt: 100, finishedAt: 110, status: 503, error: "busy" },
				{ startedAt: 120 },
			],
			finishedAt: 200,
		});
		expect(updated).toMatchObject({
			status: "error",
			usage: { inputTokens: 3, outputTokens: 5 },
			finishReason: "stop",
			error: "boom",
			finishedAt: 200,
		});
		expect(getGeneration(db, generation.id)?.attempts).toHaveLength(2);
		expect(
			updateGeneration(db, "missing", { status: "aborted" }),
		).toBeUndefined();
	});

	it("gets several generations by id, skipping unknown ones", () => {
		const a = create();
		const b = create();
		const found = getGenerations(db, [b.id, "missing", a.id, b.id]);
		expect(found.map((g) => g.id).sort()).toEqual([a.id, b.id].sort());
		expect(getGenerations(db, [])).toEqual([]);
	});

	it("rejects references to unknown conversations", () => {
		expect(() =>
			createGeneration(db, {
				conversationId: "missing",
				purpose: "title",
				settings: { provider: "p", model: "m" },
				providerSnapshot: { type: "openai" },
				inputMessageIds: [],
			}),
		).toThrow(/FOREIGN KEY/);
	});
});

describe("generation_raw", () => {
	it("overwrites the stored raw data on each save", () => {
		const generation = create();
		expect(getGenerationRaw(db, generation.id)).toBeUndefined();
		saveGenerationRaw(db, generation.id, {
			requestBody: '{"a":1}',
			responseChunks: [{ t: 0, data: "x" }],
		});
		saveGenerationRaw(db, generation.id, {
			requestBody: '{"a":1}',
			responseChunks: [
				{ t: 0, data: "x" },
				{ t: 12, data: "y" },
			],
		});
		expect(getGenerationRaw(db, generation.id)).toEqual({
			generationId: generation.id,
			requestBody: '{"a":1}',
			responseChunks: [
				{ t: 0, data: "x" },
				{ t: 12, data: "y" },
			],
		});
	});
});

describe("blobs", () => {
	it("stores by sha256 and does not duplicate", () => {
		const data = new TextEncoder().encode("hello");
		const hash = putBlob(db, { data, mediaType: "text/plain" });
		expect(hash).toBe(
			"2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
		);
		expect(putBlob(db, { data, mediaType: "text/markdown" })).toBe(hash);
		expect(db.$client.prepare("SELECT count(*) FROM blobs").pluck().get()).toBe(
			1,
		);
		const blob = getBlob(db, hash);
		expect(blob?.mediaType).toBe("text/plain");
		expect(blob?.size).toBe(5);
		expect(blob?.data.toString("utf8")).toBe("hello");
		expect(getBlob(db, "0".repeat(64))).toBeUndefined();
	});
});
