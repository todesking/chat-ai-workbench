import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob, putBlob } from "./blobs.ts";
import { createConversation, softDeleteConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import {
	type CreateGenerationInput,
	createGeneration,
	getGeneration,
	getGenerationRaw,
	getGenerations,
	type ListGenerationsOptions,
	listGenerations,
	saveGenerationRaw,
	updateGeneration,
} from "./generations.ts";
import { addMessage } from "./messages.ts";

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

	it("updates status, usage, finish reason, error, attempts, finish time and output", () => {
		const generation = create();
		const updated = updateGeneration(db, generation.id, {
			status: "error",
			usage: { inputTokens: 3, outputTokens: 5 },
			finishReason: "stop",
			error: { code: "unknown", message: "boom" },
			attempts: [
				{ startedAt: 100, finishedAt: 110, status: 503, error: "busy" },
				{ startedAt: 120 },
			],
			finishedAt: 200,
			output: [{ type: "text", text: "partial" }],
		});
		expect(updated).toMatchObject({
			status: "error",
			usage: { inputTokens: 3, outputTokens: 5 },
			finishReason: "stop",
			error: { code: "unknown", message: "boom" },
			finishedAt: 200,
			output: [{ type: "text", text: "partial" }],
		});
		expect(getGeneration(db, generation.id)?.attempts).toHaveLength(2);
		expect(
			updateGeneration(db, "missing", { status: "aborted" }),
		).toBeUndefined();
	});

	it("starts without output and rejects invalid output parts", () => {
		const generation = create();
		expect(generation.output).toBeNull();
		expect(() =>
			updateGeneration(db, generation.id, {
				// @ts-expect-error unknown part type
				output: [{ type: "image", url: "x" }],
			}),
		).toThrow();
		expect(getGeneration(db, generation.id)?.output).toBeNull();
	});

	it("records an error with status and details and rejects an invalid one", () => {
		const generation = create();
		const error = {
			code: "rate_limited",
			message: "slow down",
			status: 429,
			details: { error: { type: "rate_limit" } },
		};
		expect(updateGeneration(db, generation.id, { error })?.error).toEqual(
			error,
		);
		expect(getGeneration(db, generation.id)?.error).toEqual(error);
		expect(
			updateGeneration(db, generation.id, { error: null })?.error,
		).toBeNull();
		expect(() =>
			updateGeneration(db, generation.id, {
				// @ts-expect-error missing message
				error: { code: "x" },
			}),
		).toThrow();
		expect(getGeneration(db, generation.id)?.error).toBeNull();
	});

	it("starts without steps, then records and clears them", () => {
		const generation = create();
		expect(generation.steps).toBeNull();
		const steps = [
			{
				startedAt: 100,
				finishedAt: 150,
				attempts: [{ startedAt: 100, finishedAt: 110, status: 200 }],
				usage: { inputTokens: 3, outputTokens: 5 },
				finishReason: "tool-calls",
				toolRuns: [
					{
						toolCallId: "call_1",
						toolName: "web_fetch",
						startedAt: 120,
						finishedAt: 140,
						isError: false,
					},
				],
			},
			{ startedAt: 150, attempts: [{ startedAt: 150 }], toolRuns: [] },
		];
		expect(updateGeneration(db, generation.id, { steps })?.steps).toEqual(
			steps,
		);
		expect(getGeneration(db, generation.id)?.steps).toEqual(steps);
		expect(() =>
			updateGeneration(db, generation.id, {
				// @ts-expect-error missing toolRuns
				steps: [{ startedAt: 1, attempts: [] }],
			}),
		).toThrow();
		expect(getGeneration(db, generation.id)?.steps).toEqual(steps);
		expect(
			updateGeneration(db, generation.id, { steps: null })?.steps,
		).toBeNull();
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

describe("listGenerations", () => {
	function add(
		input: Partial<CreateGenerationInput> & {
			provider?: string;
			model?: string;
		} = {},
	) {
		const { provider = "local", model = "m1", ...rest } = input;
		return createGeneration(db, {
			conversationId,
			purpose: "reply",
			settings: { provider, model },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [],
			...rest,
		});
	}

	function ids(options: ListGenerationsOptions = {}) {
		return listGenerations(db, options).items.map((g) => g.id);
	}

	function collect(options: ListGenerationsOptions) {
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page = listGenerations(db, {
				...options,
				...(cursor === undefined ? {} : { cursor }),
			});
			seen.push(...page.items.map((g) => g.id));
			cursor = page.nextCursor;
		} while (cursor !== undefined);
		return seen;
	}

	it("orders by started_at descending with id as the tie-breaker", () => {
		const a = add({ now: 100 }).id;
		const b = add({ now: 300 }).id;
		const c = add({ now: 200 }).id;
		const d = add({ now: 200 }).id;
		const tied = [c, d].sort().reverse();
		expect(ids()).toEqual([b, ...tied, a]);
	});

	it("pages without gaps or duplicates when equal start times cross a page boundary", () => {
		const created = [100, 200, 200, 200, 200, 300, 300].map(
			(now) => add({ now }).id,
		);
		const all = ids({ limit: 50 });
		expect(all).toHaveLength(created.length);
		for (const limit of [1, 2, 3]) {
			expect(collect({ limit })).toEqual(all);
		}
		const first = listGenerations(db, { limit: 2 });
		expect(first.items).toHaveLength(2);
		expect(first.nextCursor).toEqual(expect.any(String));
		expect(listGenerations(db, { limit: 7 }).nextCursor).toBeUndefined();
	});

	it("rejects invalid cursors and limits", () => {
		for (const cursor of ["!!!", Buffer.from("[1]").toString("base64url")]) {
			expect(() => listGenerations(db, { cursor })).toThrow(
				expect.objectContaining({
					constructor: RepositoryError,
					code: "invalid_cursor",
				}),
			);
		}
		expect(() => listGenerations(db, { limit: 0 })).toThrow(RangeError);
	});

	it("filters by each field and combines filters with AND", () => {
		const other = createConversation(db).id;
		const reply = add({ now: 1 }).id;
		const title = add({ now: 2, purpose: "title" }).id;
		const failed = add({ now: 3, status: "error" }).id;
		const remote = add({ now: 4, provider: "remote" }).id;
		const m2 = add({ now: 5, model: "m2" }).id;
		const elsewhere = add({ now: 6, conversationId: other }).id;
		const remoteM2 = add({ now: 7, provider: "remote", model: "m2" }).id;

		expect(ids({ conversationId: other })).toEqual([elsewhere]);
		expect(ids({ purpose: "title" })).toEqual([title]);
		expect(ids({ status: "error" })).toEqual([failed]);
		expect(ids({ provider: "remote" })).toEqual([remoteM2, remote]);
		expect(ids({ model: "m2" })).toEqual([remoteM2, m2]);
		expect(ids({ provider: "remote", model: "m2" })).toEqual([remoteM2]);
		expect(
			ids({ conversationId, purpose: "reply", status: "running" }),
		).toEqual([remoteM2, m2, remote, reply]);
		expect(ids({ conversationId: other, provider: "remote" })).toEqual([]);
		expect(ids({ model: "m" })).toEqual([]);
	});

	it("skips trashed conversations unless includeDeleted or conversationId is given", () => {
		const trashed = createConversation(db, { title: "Old" }).id;
		const kept = add({ now: 1 }).id;
		const gone = add({ now: 2, conversationId: trashed }).id;
		softDeleteConversation(db, trashed);

		expect(ids()).toEqual([kept]);
		expect(ids({ includeDeleted: false })).toEqual([kept]);
		expect(ids({ includeDeleted: true })).toEqual([gone, kept]);
		expect(ids({ conversationId: trashed })).toEqual([gone]);
		const [item] = listGenerations(db, { conversationId: trashed }).items;
		expect(item).toMatchObject({
			conversationTitle: "Old",
			conversationDeleted: true,
		});
	});

	it("returns the summary fields with the conversation title, attempt count and message id", () => {
		const titled = createConversation(db, { title: "Chat" }).id;
		const reply = add({
			conversationId: titled,
			now: 10,
			settings: { provider: "local", model: "m1", presetId: "fast" },
		});
		updateGeneration(db, reply.id, {
			status: "complete",
			usage: { inputTokens: 3, outputTokens: 4 },
			finishReason: "stop",
			attempts: [
				{ startedAt: 10, finishedAt: 11, status: 503, error: "busy" },
				{ startedAt: 12, finishedAt: 20, status: 200 },
			],
			finishedAt: 20,
			output: [{ type: "text", text: "hi" }],
		});
		const message = addMessage(db, {
			conversationId: titled,
			parentId: null,
			role: "assistant",
			content: [{ type: "text", text: "hi" }],
			generationId: reply.id,
			now: 11,
		});
		const title = add({ conversationId: titled, now: 30, purpose: "title" });
		updateGeneration(db, title.id, {
			status: "error",
			error: { code: "x", message: "failed" },
			output: [],
		});

		const items = listGenerations(db, { conversationId: titled }).items;
		expect(items).toEqual([
			{
				id: title.id,
				conversationId: titled,
				conversationTitle: "Chat",
				conversationDeleted: false,
				purpose: "title",
				presetId: null,
				provider: "local",
				modelId: "m1",
				status: "error",
				usage: null,
				finishReason: null,
				error: { code: "x", message: "failed" },
				attemptCount: 0,
				startedAt: 30,
				finishedAt: null,
				output: [],
				messageId: null,
			},
			{
				id: reply.id,
				conversationId: titled,
				conversationTitle: "Chat",
				conversationDeleted: false,
				purpose: "reply",
				presetId: "fast",
				provider: "local",
				modelId: "m1",
				status: "complete",
				usage: { inputTokens: 3, outputTokens: 4 },
				finishReason: "stop",
				error: null,
				attemptCount: 2,
				startedAt: 10,
				finishedAt: 20,
				output: [{ type: "text", text: "hi" }],
				messageId: message.id,
			},
		]);
		expect(ids({ conversationId })).toEqual([]);
	});
});

describe("generation_raw", () => {
	it("overwrites the stored raw data of a step on each save", () => {
		const generation = create();
		expect(getGenerationRaw(db, generation.id)).toBeUndefined();
		saveGenerationRaw(db, generation.id, {
			step: 0,
			requestBody: '{"a":1}',
			responseChunks: [{ t: 0, data: "x" }],
		});
		saveGenerationRaw(db, generation.id, {
			step: 0,
			requestBody: '{"a":1}',
			responseChunks: [
				{ t: 0, data: "x" },
				{ t: 12, data: "y" },
			],
		});
		expect(getGenerationRaw(db, generation.id)).toEqual({
			generationId: generation.id,
			step: 0,
			requestBody: '{"a":1}',
			responseChunks: [
				{ t: 0, data: "x" },
				{ t: 12, data: "y" },
			],
		});
		expect(
			db.$client.prepare("SELECT count(*) FROM generation_raw").pluck().get(),
		).toBe(1);
	});

	it("keeps the raw data of each step apart", () => {
		const generation = create();
		const other = create();
		saveGenerationRaw(db, generation.id, {
			step: 0,
			requestBody: "step 0",
			responseChunks: [{ t: 0, data: "a" }],
		});
		saveGenerationRaw(db, generation.id, {
			step: 1,
			requestBody: "step 1",
			responseChunks: [{ t: 0, data: "b" }],
		});
		saveGenerationRaw(db, other.id, {
			step: 1,
			requestBody: "other",
			responseChunks: [],
		});
		saveGenerationRaw(db, generation.id, {
			step: 1,
			requestBody: "step 1 again",
			responseChunks: [{ t: 0, data: "c" }],
		});
		expect(getGenerationRaw(db, generation.id)?.requestBody).toBe("step 0");
		expect(getGenerationRaw(db, generation.id, 0)?.requestBody).toBe("step 0");
		expect(getGenerationRaw(db, generation.id, 1)).toEqual({
			generationId: generation.id,
			step: 1,
			requestBody: "step 1 again",
			responseChunks: [{ t: 0, data: "c" }],
		});
		expect(getGenerationRaw(db, generation.id, 2)).toBeUndefined();
		expect(getGenerationRaw(db, other.id)).toBeUndefined();
		expect(getGenerationRaw(db, other.id, 1)?.requestBody).toBe("other");
	});

	it("rejects an invalid step", () => {
		const generation = create();
		for (const step of [-1, 0.5]) {
			expect(() =>
				saveGenerationRaw(db, generation.id, {
					step,
					requestBody: "",
					responseChunks: [],
				}),
			).toThrow();
		}
	});

	it("is deleted with the generation", () => {
		const generation = create();
		for (const step of [0, 1]) {
			saveGenerationRaw(db, generation.id, {
				step,
				requestBody: "",
				responseChunks: [],
			});
		}
		db.$client.prepare("DELETE FROM generations").run();
		expect(
			db.$client.prepare("SELECT count(*) FROM generation_raw").pluck().get(),
		).toBe(0);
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
