import type {
	Config,
	GenerationEvent,
	JsonObject,
	ToolCallPart,
	ToolResultPart,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { createConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	getLlmCallRaw,
	getLlmCalls,
	getToolRuns,
	stepTotals,
} from "../db/generation-records.ts";
import { getGeneration, listGenerations } from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import { toModelMessages } from "../llm/messages.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import { createToolRegistry } from "../tools/registry.ts";
import { defineTool, type ToolResult } from "../tools/types.ts";
import { PREFETCH_FAILED_ERROR_CODE } from "./errors.ts";
import type { GenerationRunner } from "./runner.ts";
import { type MockLlm, mockLlm, testProviders } from "./test-helpers.ts";

const config: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
	},
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: { provider: "mock", model: "model-1" },
		},
		{
			id: "title-preset",
			name: "Titles",
			settings: {
				provider: "mock",
				model: "small",
				prefetchUrls: { onError: "fail" },
			},
		},
	],
	defaultPresetId: "preset-1",
	titleGeneration: { presetId: "title-preset" },
};

// Answers the pages of `pages`, fails with http_error for the others and
// never answers "https://hang.example/".
let pages: Record<string, string>;
let fetched: string[];
const webFetchTool = defineTool({
	name: "web_fetch",
	description: "Fetches a page.",
	inputSchema: z.strictObject({
		url: z.string(),
		offset: z.number().int().optional(),
	}),
	optionsSchema: z.strictObject({ maxChars: z.number().int().default(100) }),
	execute(input, options, ctx): Promise<ToolResult> {
		fetched.push(input.url);
		if (input.url === "https://hang.example/") return new Promise(() => {});
		const page = pages[input.url];
		if (page === undefined) {
			return Promise.resolve({
				output: { url: input.url, error: "http_error", message: "HTTP 404" },
				isError: true,
			});
		}
		return Promise.resolve({
			output: { url: input.url, text: page.slice(0, options.maxChars) },
			sources: [{ sourceId: ctx.sourceId("url", 0), url: input.url }],
		});
	},
});

const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({ text: z.string() }),
	optionsSchema: z.strictObject({}),
	async execute(input) {
		return { output: { echo: input.text } };
	},
});

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let clock: number;
let conversationId: string;

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function post(message: string, settings: JsonObject, parentId?: string) {
	const result = conversations.postMessages({
		conversationId,
		parentId: parentId ?? null,
		message: { role: "user", content: text(message) },
		generate: { patch: settings },
	});
	if (result.generation === undefined) throw new Error("no generation");
	return result.generation;
}

async function collect(
	iterator: AsyncIterable<GenerationEvent>,
): Promise<GenerationEvent[]> {
	const events: GenerationEvent[] = [];
	for await (const event of iterator) events.push(event);
	return events;
}

// The number of tool runs of the application (the prefetch) and of LLM
// calls a generation recorded.
function recordCounts(generationId: string) {
	return {
		appRuns: getToolRuns(db, generationId).filter((run) => run.call === null)
			.length,
		llmCalls: getLlmCalls(db, generationId).length,
	};
}

function appCall(url: string): ToolCallPart {
	return {
		type: "tool-call",
		toolCallId: expect.stringMatching(/^app_[0-9a-f]{32}$/),
		toolName: "web_fetch",
		input: { url },
		origin: "app",
	};
}

function pageResult(url: string, page: string, turn = 0): ToolResultPart {
	return {
		type: "tool-result",
		toolCallId: expect.stringMatching(/^app_/),
		toolName: "web_fetch",
		isError: false,
		output: { url, text: page },
		sources: [{ sourceId: `turn${turn}url0`, url }],
	};
}

function notFoundResult(url: string): ToolResultPart {
	return {
		type: "tool-result",
		toolCallId: expect.stringMatching(/^app_/),
		toolName: "web_fetch",
		isError: true,
		output: { url, error: "http_error", message: "HTTP 404" },
	};
}

beforeEach(() => {
	vi.useFakeTimers({
		toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
	});
	db = openMemoryDatabase();
	llm = mockLlm();
	pages = {
		"https://a.example/": "Page A",
		"https://b.example/": "Page B",
	};
	fetched = [];
	clock = 1000;
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		tools: createToolRegistry([webFetchTool, echoTool]),
		now: () => ++clock,
		logger: { warn: () => {} },
	}));
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
	vi.useRealTimers();
});

describe("replies without tools after a reply with web_fetch", () => {
	it("define web_fetch without letting the model call it", async () => {
		const first = post("Read https://a.example/", {
			prefetchUrls: { onError: "fail" },
		});
		const firstStream = await llm.next();
		const definitions = firstStream.request.tools;
		firstStream.text("Summary");
		firstStream.finish();
		await runner.wait(first.id);
		expect(fetched).toEqual(["https://a.example/"]);

		const { id, assistantMessageId } = post(
			"More",
			{ prefetchUrls: null, tools: null },
			first.assistantMessageId,
		);
		const stream = await llm.next();
		expect(stream.request.settings).not.toHaveProperty("tools");
		expect(definitions?.map((tool) => tool.name)).toEqual(["web_fetch"]);
		expect(stream.request.tools).toEqual(definitions);
		expect(stream.request.toolChoice).toBe("none");
		// Called all the same.
		stream.toolCall("call_1", "web_fetch", { url: "https://b.example/" });
		stream.finish("tool-calls");
		await runner.wait(id);

		expect(fetched).toEqual(["https://a.example/"]);
		expect(llm.streams).toHaveLength(2);
		expect(getToolRuns(db, id)).toEqual([]);
		expect(getMessage(db, assistantMessageId)?.content).toEqual([
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "web_fetch",
				input: { url: "https://b.example/" },
			},
		]);
		expect(getGeneration(db, id)).toMatchObject({
			status: "complete",
			toolOptions: null,
		});
		expect(getLlmCallsWithContext(db, id)[0]?.context).toMatchObject({
			tools: definitions,
			toolChoice: "none",
		});
	});
});

describe("URL prefetch", () => {
	it("fetches the URLs of the user message before the first LLM call", async () => {
		const { id, assistantMessageId } = post(
			"Summarize https://a.example/ and [B](https://b.example/).",
			{ prefetchUrls: { onError: "fail" } },
		);
		const events = collect(runner.events(id));
		const stream = await llm.next();
		expect(fetched).toEqual(["https://a.example/", "https://b.example/"]);

		const prefetched = [
			appCall("https://a.example/"),
			appCall("https://b.example/"),
			pageResult("https://a.example/", "Page A"),
			pageResult("https://b.example/", "Page B", 1),
		];
		expect(stream.request.messages).toEqual([
			{
				role: "user",
				content: text(
					"Summarize https://a.example/ and [B](https://b.example/).",
				),
			},
			{ role: "assistant", content: prefetched },
		]);
		const [callA, callB, resultA, resultB] =
			stream.request.messages[1]?.content ?? [];
		expect(callA?.type === "tool-call" && callA.toolCallId).toBe(
			resultA?.type === "tool-result" && resultA.toolCallId,
		);
		expect(callB?.type === "tool-call" && callB.toolCallId).toBe(
			resultB?.type === "tool-result" && resultB.toolCallId,
		);
		// Sent to the provider like calls the model made.
		const sent = await toModelMessages(stream.request.messages);
		expect(sent[1]).toEqual({
			role: "assistant",
			content: [
				{
					type: "tool-call",
					toolCallId: expect.any(String),
					toolName: "web_fetch",
					input: { url: "https://a.example/" },
				},
				{
					type: "tool-call",
					toolCallId: expect.any(String),
					toolName: "web_fetch",
					input: { url: "https://b.example/" },
				},
			],
		});
		expect(sent[2]?.role).toBe("tool");
		// The model gets web_fetch, although the settings do not enable it.
		expect(stream.request.tools?.map((tool) => tool.name)).toEqual([
			"web_fetch",
		]);
		expect(stream.request.toolChoice).toBe("auto");

		stream.text("Summary");
		stream.finish();
		await runner.wait(id);

		const content = [...prefetched, { type: "text", text: "Summary" }];
		expect(getMessage(db, assistantMessageId)?.content).toEqual(content);
		const generation = getGeneration(db, id);
		expect(generation).toMatchObject({
			status: "complete",
			output: content,
			toolOptions: { web_fetch: { maxChars: 100 } },
		});
		const calls = getLlmCallsWithContext(db, id);
		expect(calls).toEqual([
			expect.objectContaining({
				call: 0,
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
				usage: { inputTokens: 1, outputTokens: 2 },
				finishReason: "stop",
			}),
		]);
		for (const run of getToolRuns(db, id)) {
			expect(run.finishedAt).toBeLessThan(calls[0]?.startedAt ?? 0);
		}
		expect(stepTotals(calls)).toEqual({
			usage: { inputTokens: 1, outputTokens: 2 },
			finishReason: "stop",
			elidedToolResults: 0,
		});
		expect(getLlmCallRaw(db, id, 0)).toMatchObject({
			requestBody: '{"mock":true}',
		});
		expect(getLlmCallRaw(db, id, 1)).toBeUndefined();
		// The prefetch is recorded as tool runs without an LLM call, before the
		// only LLM call, which was given their parts.
		expect(getToolRuns(db, id)).toEqual(
			[0, 1].map((seq) => ({
				seq,
				call: null,
				toolCallId: expect.stringMatching(/^app_/),
				toolName: "web_fetch",
				callPart: seq,
				resultPart: seq + 2,
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				isError: false,
			})),
		);
		expect(calls).toEqual([
			expect.objectContaining({ call: 0, outputStart: 4, outputEnd: 5 }),
		]);
		expect(calls[0]?.context.messages.at(-1)).toEqual({
			role: "assistant",
			parts: [0, 1, 2, 3].map((output) => ({ ref: { output } })),
		});

		const all = (await events).map(({ seq: _, ...event }) => event);
		expect(all.map((event) => event.type)).toEqual([
			"started",
			"part",
			"part",
			"part",
			"part",
			"llm-call-start",
			"part-start",
			"delta",
			"part-end",
			"usage",
			"finished",
		]);
		// Nothing announces the prefetch, which is no LLM call.
		expect(all[1]).toEqual({
			type: "part",
			index: 0,
			part: appCall("https://a.example/"),
		});
		expect(all[5]).toEqual({
			type: "llm-call-start",
			call: 0,
			elidedToolResults: 0,
		});
		expect(all[6]).toMatchObject({ type: "part-start", index: 4 });
	});

	it("gives the pages source IDs that the history does not have", async () => {
		const settings = { prefetchUrls: { onError: "fail" } };
		const first = post("Read https://a.example/", settings);
		const firstStream = await llm.next();
		firstStream.text("Summary");
		firstStream.finish();
		await runner.wait(first.id);

		const { id } = post(
			"Now https://b.example/ and https://a.example/",
			settings,
			first.assistantMessageId,
		);
		const stream = await llm.next();
		const results = stream.request.messages.flatMap(({ content }) =>
			content.filter((part) => part.type === "tool-result"),
		);
		expect(results).toEqual([
			pageResult("https://a.example/", "Page A", 0),
			pageResult("https://b.example/", "Page B", 1),
			pageResult("https://a.example/", "Page A", 2),
		]);
		// The model's own calls go on from there.
		stream.toolCall("call_1", "web_fetch", { url: "https://b.example/" });
		stream.finish("tool-calls");
		const second = await llm.next();
		expect(second.request.messages.at(-1)?.content.at(-1)).toMatchObject({
			sources: [{ sourceId: "turn3url0" }],
		});
		second.text("Done");
		second.finish();
		await runner.wait(id);
	});

	it("keeps the tools and options of the settings", async () => {
		const { id } = post("https://a.example/", {
			tools: { echo: {}, web_fetch: { maxChars: 3 } },
			prefetchUrls: { onError: "fail" },
		});
		const stream = await llm.next();
		expect(stream.request.tools?.map((tool) => tool.name)).toEqual([
			"echo",
			"web_fetch",
		]);
		expect(stream.request.messages[1]?.content[1]).toEqual(
			pageResult("https://a.example/", "Pag"),
		);
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.toolOptions).toEqual({
			echo: {},
			web_fetch: { maxChars: 3 },
		});
	});

	it("fetches at most maxUrls URLs", async () => {
		const { id } = post(
			"https://a.example/ https://a.example/ https://b.example/ https://c.example/",
			{ prefetchUrls: { onError: "continue", maxUrls: 2 } },
		);
		const stream = await llm.next();
		expect(fetched).toEqual(["https://a.example/", "https://b.example/"]);
		stream.finish();
		await runner.wait(id);
	});

	it("ends with prefetch_failed without calling the LLM when a fetch fails", async () => {
		const { id, assistantMessageId } = post(
			"Compare https://a.example/ with https://missing.example/x",
			{ prefetchUrls: { onError: "fail" } },
		);
		const events = collect(runner.events(id));
		await runner.wait(id);
		expect(llm.streams).toHaveLength(0);

		const content = [
			appCall("https://a.example/"),
			appCall("https://missing.example/x"),
			pageResult("https://a.example/", "Page A"),
			notFoundResult("https://missing.example/x"),
		];
		const error = {
			code: PREFETCH_FAILED_ERROR_CODE,
			message: "Failed to fetch https://missing.example/x (http_error)",
			details: {
				failures: [
					{
						url: "https://missing.example/x",
						code: "http_error",
						message: "HTTP 404",
					},
				],
			},
		};
		expect(getMessage(db, assistantMessageId)?.content).toEqual(content);
		expect(getGeneration(db, id)).toMatchObject({
			status: "error",
			output: content,
			error,
		});
		expect(getLlmCalls(db, id)).toEqual([]);
		expect(
			getToolRuns(db, id).map((run) => [
				run.call,
				run.callPart,
				run.resultPart,
				run.isError,
			]),
		).toEqual([
			[null, 0, 2, false],
			[null, 1, 3, true],
		]);
		expect(stepTotals(getLlmCalls(db, id))).toEqual({
			usage: null,
			finishReason: null,
			elidedToolResults: 0,
		});
		expect(
			listGenerations(db, { conversationId }).items.map((g) => [
				g.attemptCount,
				g.usage,
				g.finishReason,
			]),
		).toEqual([[0, null, null]]);
		expect(getLlmCallRaw(db, id, 0)).toBeUndefined();
		expect((await events).at(-1)).toMatchObject({
			type: "error",
			error,
			content,
		});
	});

	it("gives the model the failures with onError continue", async () => {
		const { id } = post("https://missing.example/", {
			prefetchUrls: { onError: "continue" },
		});
		const stream = await llm.next();
		expect(stream.request.messages[1]).toEqual({
			role: "assistant",
			content: [
				appCall("https://missing.example/"),
				notFoundResult("https://missing.example/"),
			],
		});
		stream.text("Could not read it");
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.status).toBe("complete");
		expect(recordCounts(id)).toEqual({ appRuns: 1, llmCalls: 1 });
	});

	it("has no prefetch step without URLs, and none without prefetchUrls", async () => {
		const first = post("No links, `https://code.example/`", {
			prefetchUrls: { onError: "fail" },
		});
		const stream = await llm.next();
		expect(stream.request.messages).toHaveLength(1);
		// web_fetch is still given to the model.
		expect(stream.request.tools?.map((tool) => tool.name)).toEqual([
			"web_fetch",
		]);
		stream.text("Answer");
		stream.finish();
		await runner.wait(first.id);
		expect(recordCounts(first.id)).toEqual({ appRuns: 0, llmCalls: 1 });

		// URLs of earlier messages are not fetched again.
		const second = post(
			"Go on",
			{ prefetchUrls: { onError: "fail" } },
			first.assistantMessageId,
		);
		const secondStream = await llm.next();
		secondStream.finish();
		await runner.wait(second.id);
		expect(recordCounts(second.id)).toEqual({ appRuns: 0, llmCalls: 1 });

		const plain = post("Read https://a.example/", {});
		const plainStream = await llm.next();
		expect(plainStream.request.tools).toBeUndefined();
		expect(plainStream.request.messages).toHaveLength(1);
		plainStream.finish();
		await runner.wait(plain.id);
		expect(recordCounts(plain.id)).toEqual({ appRuns: 0, llmCalls: 1 });
		expect(getGeneration(db, plain.id)?.toolOptions).toBeNull();
		expect(fetched).toEqual([]);
	});

	it("does not prefetch in title generations", async () => {
		const untitled = createConversation(db, { now: 2 }).id;
		conversations.postMessages({
			conversationId: untitled,
			parentId: null,
			message: { role: "user", content: text("Read https://a.example/") },
		});
		const generation = runner.regenerateTitle(untitled);
		const title = await llm.next();
		expect(title.request.settings.prefetchUrls).toEqual({ onError: "fail" });
		expect(title.request.tools).toBeUndefined();
		expect(title.request.messages.at(-2)).toEqual({
			role: "user",
			content: text("Read https://a.example/"),
		});
		title.text("Title");
		title.finish();
		await runner.wait(generation.id);
		expect(fetched).toEqual([]);
		expect(getGeneration(db, generation.id)).toMatchObject({
			status: "complete",
			toolOptions: null,
		});
		expect(recordCounts(generation.id)).toEqual({ appRuns: 0, llmCalls: 1 });
	});

	it("aborts during the prefetch and keeps the parts so far", async () => {
		const { id, assistantMessageId } = post(
			"https://a.example/ https://hang.example/",
			{ prefetchUrls: { onError: "fail" } },
		);
		const events = collect(runner.events(id));
		await vi.waitFor(() => expect(fetched).toHaveLength(2));

		// Progress is saved while the tools run.
		vi.advanceTimersByTime(1000);
		const calls = [
			appCall("https://a.example/"),
			appCall("https://hang.example/"),
		];
		expect(getMessage(db, assistantMessageId)?.content).toEqual(calls);
		expect(recordCounts(id)).toEqual({ appRuns: 2, llmCalls: 0 });

		expect(runner.abort(id)).toBe(true);
		await runner.wait(id);
		expect(llm.streams).toHaveLength(0);
		expect(getGeneration(db, id)).toMatchObject({
			status: "aborted",
			output: calls,
		});
		expect(
			getToolRuns(db, id).map((run) => [run.call, run.finishedAt]),
		).toEqual([
			[null, expect.any(Number)],
			[null, undefined],
		]);
		expect(getLlmCalls(db, id)).toEqual([]);
		expect((await events).at(-1)).toMatchObject({
			type: "aborted",
			content: calls,
		});
	});

	it("counts only the LLM calls for maxSteps", async () => {
		const { id } = post("https://a.example/", {
			tools: { echo: {} },
			maxSteps: 1,
			prefetchUrls: { onError: "fail" },
		});
		const stream = await llm.next();
		expect(stream.request.toolChoice).toBe("none");
		stream.toolCall("call_1", "echo", { text: "x" });
		stream.finish("tool-calls");
		await runner.wait(id);
		expect(llm.streams).toHaveLength(1);
		expect(getGeneration(db, id)?.status).toBe("complete");
		expect(recordCounts(id)).toEqual({ appRuns: 1, llmCalls: 1 });

		const two = post("https://a.example/", {
			tools: { echo: {} },
			maxSteps: 2,
			prefetchUrls: { onError: "fail" },
		});
		const first = await llm.next();
		expect(first.request.toolChoice).toBe("auto");
		first.toolCall("call_1", "echo", { text: "x" });
		first.finish("tool-calls");
		const second = await llm.next();
		expect(second.request.toolChoice).toBe("none");
		second.finish();
		await runner.wait(two.id);
		expect(recordCounts(two.id)).toEqual({ appRuns: 1, llmCalls: 2 });
	});
});
