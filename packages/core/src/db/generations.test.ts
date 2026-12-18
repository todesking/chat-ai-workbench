import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob, putBlob } from "./blobs.ts";
import { createConversation, softDeleteConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { saveGenerationStep } from "./generation-steps.ts";
import {
	appendResponseChunks,
	type CreateGenerationInput,
	createGeneration,
	getGeneration,
	getGenerationRaw,
	getMessageGenerations,
	type ListGenerationsOptions,
	listGenerations,
	saveRequestBody,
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
			model: "m1",
			status: "running",
			startedAt: 100,
			finishedAt: null,
			inputMessageIds: ["a", "b"],
			providerSnapshot: { type: "openai-compatible", baseURL: "http://x/v1" },
		});
		expect(getGeneration(db, generation.id)).toEqual(generation);
		expect(getGeneration(db, "missing")).toBeUndefined();
	});

	it("updates status, error, finish time and output", () => {
		const generation = create();
		const updated = updateGeneration(db, generation.id, {
			status: "error",
			error: { code: "unknown", message: "boom" },
			finishedAt: 200,
			output: [{ type: "text", text: "partial" }],
		});
		expect(updated).toMatchObject({
			status: "error",
			error: { code: "unknown", message: "boom" },
			finishedAt: 200,
			output: [{ type: "text", text: "partial" }],
		});
		expect(getGeneration(db, generation.id)).toEqual(updated);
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

	it("records the project context and rejects an invalid one", () => {
		const generation = create();
		expect(generation.projectContext).toBeNull();
		const projectContext = {
			projectId: "p1",
			name: "Research",
			instructions: "Be precise",
			documents: [
				{ id: "d1", name: "notes.md", mediaType: "text/markdown", chars: 42 },
			],
			tools: ["search_project_documents", "read_project_document"],
		};
		expect(
			updateGeneration(db, generation.id, { projectContext })?.projectContext,
		).toEqual(projectContext);
		expect(getGeneration(db, generation.id)?.projectContext).toEqual(
			projectContext,
		);
		expect(() =>
			updateGeneration(db, generation.id, {
				projectContext: {
					...projectContext,
					documents: [
						{ id: "d1", name: "x", mediaType: "text/plain", chars: -1 },
					],
				},
			}),
		).toThrow();
		expect(
			updateGeneration(db, generation.id, { projectContext: null })
				?.projectContext,
		).toBeNull();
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

	it("gets several generations by id, skipping unknown ones", () => {
		const a = create();
		const b = create();
		const found = getMessageGenerations(db, [b.id, "missing", a.id, b.id]);
		expect(found.map((g) => g.id).sort()).toEqual([a.id, b.id].sort());
		expect(getMessageGenerations(db, [])).toEqual([]);
	});

	it("reads only what a message shows of its generation", () => {
		const a = create();
		updateGeneration(db, a.id, {
			status: "complete",
			output: [{ type: "text", text: "long output" }],
		});
		saveGenerationStep(db, a.id, 0, {
			kind: "llm",
			startedAt: 100,
			attempts: [{ startedAt: 100 }],
			usage: { inputTokens: 1 },
			finishReason: "stop",
			toolRuns: [],
		});
		expect(getMessageGenerations(db, [a.id])).toEqual([
			{
				id: a.id,
				provider: a.provider,
				model: a.model,
				status: "complete",
				usage: { inputTokens: 1 },
				finishReason: "stop",
				error: null,
			},
		]);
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
			finishedAt: 20,
			output: [{ type: "text", text: "hi" }],
		});
		saveGenerationStep(db, reply.id, 0, {
			kind: "llm",
			startedAt: 10,
			finishedAt: 13,
			attempts: [
				{ startedAt: 10, finishedAt: 11, status: 503, error: "busy" },
				{ startedAt: 12, finishedAt: 13, status: 200 },
			],
			usage: { inputTokens: 1, outputTokens: 4 },
			providerUsage: { in: 1 },
			finishReason: "tool-calls",
			toolRuns: [{ toolCallId: "call_1", toolName: "t", startedAt: 13 }],
		});
		saveGenerationStep(db, reply.id, 1, {
			kind: "llm",
			startedAt: 14,
			finishedAt: 20,
			attempts: [{ startedAt: 14, finishedAt: 20, status: 200 }],
			usage: { inputTokens: 2 },
			finishReason: "stop",
			toolRuns: [],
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
				model: "m1",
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
				model: "m1",
				status: "complete",
				usage: { inputTokens: 3, outputTokens: 4 },
				finishReason: "stop",
				error: null,
				attemptCount: 3,
				startedAt: 10,
				finishedAt: 20,
				output: [{ type: "text", text: "hi" }],
				messageId: message.id,
			},
		]);
		expect(ids({ conversationId })).toEqual([]);
	});
});

describe("raw data", () => {
	const rawRows = () =>
		db.$client
			.prepare(
				"SELECT (SELECT count(*) FROM generation_raw), (SELECT count(*) FROM generation_raw_chunks)",
			)
			.raw()
			.get();
	// The raw data refers to the step's row.
	const createWithSteps = (steps: number) => {
		const generation = create();
		for (let step = 0; step < steps; step++) {
			saveGenerationStep(db, generation.id, step, {
				kind: "llm",
				startedAt: step,
				attempts: [],
				toolRuns: [],
			});
		}
		return generation;
	};

	it("replaces the request body of a step", () => {
		const generation = createWithSteps(1);
		expect(getGenerationRaw(db, generation.id)).toBeUndefined();
		for (const requestBody of ['{"a":1}', '{"a":2}']) {
			saveRequestBody(db, generation.id, { step: 0, requestBody });
			expect(getGenerationRaw(db, generation.id)).toEqual({
				generationId: generation.id,
				step: 0,
				requestBody,
				responseChunks: [],
			});
		}
		expect(rawRows()).toEqual([1, 0]);
	});

	it("joins the appended chunks in the order of their positions", () => {
		const generation = createWithSteps(1);
		const chunks = Array.from({ length: 12 }, (_, t) => ({ t, data: `${t}` }));
		saveRequestBody(db, generation.id, { step: 0, requestBody: "" });
		// 10 sorts before 2 as text.
		for (const [start, end] of [
			[10, 12],
			[0, 2],
			[2, 10],
		] as const) {
			appendResponseChunks(db, generation.id, {
				step: 0,
				seq: start,
				chunks: chunks.slice(start, end),
			});
		}
		expect(getGenerationRaw(db, generation.id)?.responseChunks).toEqual(chunks);
		expect(rawRows()).toEqual([1, 3]);
	});

	it("adds no row for no chunks", () => {
		const generation = create();
		appendResponseChunks(db, generation.id, { step: 0, seq: 0, chunks: [] });
		expect(rawRows()).toEqual([0, 0]);
	});

	it("does not overwrite stored chunks", () => {
		const generation = createWithSteps(1);
		saveRequestBody(db, generation.id, { step: 0, requestBody: "" });
		const append = (data: string) =>
			appendResponseChunks(db, generation.id, {
				step: 0,
				seq: 0,
				chunks: [{ t: 0, data }],
			});
		append("first");
		expect(() => append("second")).toThrow(/UNIQUE constraint failed/);
		expect(getGenerationRaw(db, generation.id)?.responseChunks).toEqual([
			{ t: 0, data: "first" },
		]);
	});

	it("keeps the raw data of each step apart", () => {
		const generation = createWithSteps(2);
		const other = createWithSteps(2);
		const save = (id: string, step: number, data: string) => {
			saveRequestBody(db, id, { step, requestBody: `request ${data}` });
			appendResponseChunks(db, id, {
				step,
				seq: 0,
				chunks: [{ t: 0, data }],
			});
		};
		save(generation.id, 0, "a");
		save(generation.id, 1, "b");
		save(other.id, 1, "c");
		expect(getGenerationRaw(db, generation.id)).toEqual(
			getGenerationRaw(db, generation.id, 0),
		);
		expect(getGenerationRaw(db, generation.id, 0)).toEqual({
			generationId: generation.id,
			step: 0,
			requestBody: "request a",
			responseChunks: [{ t: 0, data: "a" }],
		});
		expect(getGenerationRaw(db, generation.id, 1)).toEqual({
			generationId: generation.id,
			step: 1,
			requestBody: "request b",
			responseChunks: [{ t: 0, data: "b" }],
		});
		expect(getGenerationRaw(db, generation.id, 2)).toBeUndefined();
		expect(getGenerationRaw(db, other.id)).toBeUndefined();
		expect(getGenerationRaw(db, other.id, 1)?.responseChunks).toEqual([
			{ t: 0, data: "c" },
		]);
	});

	it("rejects invalid positions", () => {
		const { id } = create();
		const chunks = [{ t: 0, data: "" }];
		for (const invalid of [-1, 0.5]) {
			expect(() =>
				saveRequestBody(db, id, { step: invalid, requestBody: "" }),
			).toThrow();
			expect(() =>
				appendResponseChunks(db, id, { step: invalid, seq: 0, chunks }),
			).toThrow();
			expect(() =>
				appendResponseChunks(db, id, { step: 0, seq: invalid, chunks }),
			).toThrow();
		}
	});

	it("is deleted with its step and so with the generation", () => {
		const { id } = createWithSteps(2);
		for (const step of [0, 1]) {
			saveRequestBody(db, id, { step, requestBody: "" });
			appendResponseChunks(db, id, {
				step,
				seq: 0,
				chunks: [{ t: 0, data: "" }],
			});
		}
		expect(rawRows()).toEqual([2, 2]);
		db.$client.prepare("DELETE FROM generation_steps WHERE step = 1").run();
		expect(rawRows()).toEqual([1, 1]);
		expect(getGenerationRaw(db, id, 1)).toBeUndefined();
		db.$client.prepare("DELETE FROM generations").run();
		expect(rawRows()).toEqual([0, 0]);
	});

	it("cannot be written for a step without a row", () => {
		const { id } = createWithSteps(1);
		expect(() => saveRequestBody(db, id, { step: 1, requestBody: "" })).toThrow(
			/FOREIGN KEY constraint failed/,
		);
		expect(() =>
			appendResponseChunks(db, id, {
				step: 1,
				seq: 0,
				chunks: [{ t: 0, data: "" }],
			}),
		).toThrow(/FOREIGN KEY constraint failed/);
		expect(rawRows()).toEqual([0, 0]);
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
