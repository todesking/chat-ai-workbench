import {
	type Config,
	citeMarker,
	type GenerationEvent,
	type JsonObject,
	JsonObjectSchema,
	type MessageContent,
	type ToolCallPart,
	type ToolResultPart,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { TITLE_REQUEST } from "../context/title-request.ts";
import { getLlmCallTokens } from "../context/tokens.ts";
import { getBlob } from "../db/blobs.ts";
import {
	createConversation,
	softDeleteConversation,
} from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	getLlmCallRaw,
	getLlmCalls,
	getToolRuns,
	stepTotals,
} from "../db/generation-records.ts";
import { getGeneration, listGenerations } from "../db/generations.ts";
import { addMessage, getMessage } from "../db/messages.ts";
import { generations } from "../db/schema.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import { streamLlm } from "../llm/adapter.ts";
import {
	anthropicTextStream,
	anthropicToolCallStream,
} from "../llm/anthropic-fixtures.ts";
import { toModelMessages } from "../llm/messages.ts";
import { openaiResponsesStream } from "../llm/openai-fixtures.ts";
import { mockFetch, type SseEvent, sseChunks } from "../llm/test-helpers.ts";
import type { LlmMessage, LlmRequest } from "../llm/types.ts";
import type { Conversations } from "../operations/conversations.ts";
import type { PostMessagesInput } from "../operations/prepare-messages.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import {
	createKagiSearchTool,
	KAGI_SEARCH_URL,
} from "../tools/kagi-search/kagi-search.ts";
import { createToolRegistry } from "../tools/registry.ts";
import { defineTool, type ToolFetch, type ToolResult } from "../tools/types.ts";
import { createWebFetchTool } from "../tools/web-fetch/web-fetch.ts";
import type { GenerationRunner } from "./runner.ts";
import {
	type MockLlm,
	type MockLlmStream,
	mockLlm,
	settle,
	testProviders,
	withStatus,
} from "./test-helpers.ts";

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
			settings: { provider: "mock", model: "small", tools: { echo: {} } },
		},
	],
	defaultPresetId: "preset-1",
	titleGeneration: { presetId: "title-preset" },
};

const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({ text: z.string() }),
	optionsSchema: z.strictObject({
		prefix: z.string().optional(),
		suffix: z.string().default(""),
	}),
	async execute(input, options, ctx) {
		const body = `Body of ${input.text}`;
		const blobHash = await ctx.saveBlob(
			new TextEncoder().encode(body),
			"text/markdown",
		);
		return {
			output: { echo: `${options.prefix ?? ""}${input.text}${options.suffix}` },
			body: { blobHash, mediaType: "text/markdown" },
		};
	},
});

// Waits until the test opens its gate; never settles otherwise.
let gates: Map<string, (result: ToolResult) => void>;
let gateStarts: string[];
const gateTool = defineTool({
	name: "gate",
	description: "Waits for the test.",
	inputSchema: z.strictObject({ id: z.string() }),
	optionsSchema: z.strictObject({}),
	execute(input) {
		gateStarts.push(input.id);
		return new Promise((resolve) => gates.set(input.id, resolve));
	},
});

const failTool = defineTool({
	name: "fail",
	description: "Always fails.",
	inputSchema: z.strictObject({}),
	optionsSchema: z.strictObject({}),
	async execute() {
		throw new Error("boom");
	},
});

// Gives two sources, after the test opened the gate of `id` when it has one.
const sourcesTool = defineTool({
	name: "sources",
	description: "Gives sources.",
	inputSchema: z.strictObject({ id: z.string().optional() }),
	optionsSchema: z.strictObject({}),
	async execute({ id }, _options, ctx) {
		if (id !== undefined) {
			await new Promise((resolve) => gates.set(id, resolve));
		}
		return {
			output: {},
			sources: [0, 1].map((index) => ({
				sourceId: ctx.sourceId("search", index),
				title: `Source ${index}`,
			})),
		};
	},
});

const registry = createToolRegistry([
	echoTool,
	gateTool,
	failTool,
	sourcesTool,
]);

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let clock: number;
let conversationId: string;

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function post(settings: JsonObject, parentId: string | null = null) {
	const input: PostMessagesInput = {
		conversationId,
		parentId,
		message: { role: "user", content: text("Q") },
		generate: { patch: settings },
	};
	const result = conversations.postMessages(input);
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

function openGate(id: string, result: ToolResult = { output: { id } }) {
	const resolve = gates.get(id);
	if (resolve === undefined) throw new Error(`Gate ${id} did not start`);
	resolve(result);
}

function setRaw(stream: MockLlmStream, step: number) {
	stream.rawData.requestBody = JSON.stringify({ step });
	stream.rawData.attempts = [
		{ startedAt: step * 10, finishedAt: step * 10 + 1, status: 200 },
	];
}

function createRunner(
	options: Partial<ConstructorParameters<typeof GenerationRunner>[0]> = {},
) {
	return runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		tools: registry,
		now: () => ++clock,
		logger: { warn: () => {} },
		...options,
	});
}

beforeEach(() => {
	vi.useFakeTimers({
		toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
	});
	db = openMemoryDatabase();
	llm = mockLlm();
	gates = new Map();
	gateStarts = [];
	clock = 1000;
	({ runner, conversations } = createRunner());
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
	vi.useRealTimers();
});

describe("tool steps", () => {
	it("runs the tool calls and continues with the next step", async () => {
		const { id, assistantMessageId } = post({
			tools: { echo: { prefix: "> " } },
		});
		const events = collect(runner.events(id));
		const first = await llm.next();
		setRaw(first, 0);
		expect(first.request.tools).toEqual([
			{
				name: "echo",
				description: "Echoes the text.",
				inputSchema: expect.objectContaining({ type: "object" }),
			},
		]);
		expect(first.request.toolChoice).toBe("auto");
		expect(first.request.messages).toEqual([
			{ role: "user", content: text("Q") },
		]);
		first.text("Let me ", "check");
		first.toolCall("call_1", "echo", { text: "hi" }, { mock: { id: "item" } });
		first.finish(
			"tool-calls",
			{ inputTokens: 10, outputTokens: 5 },
			{ step: 0 },
		);

		const second = await llm.next();
		setRaw(second, 1);
		const sentResult = second.request.messages.at(-1)?.content.at(2);
		const blobHash =
			sentResult?.type === "tool-result"
				? sentResult.body?.blobHash
				: undefined;
		expect(blobHash).toMatch(/^[0-9a-f]{64}$/);
		const toolCall: ToolCallPart = {
			type: "tool-call",
			toolCallId: "call_1",
			toolName: "echo",
			input: { text: "hi" },
			providerMetadata: { mock: { id: "item" } },
		};
		const toolResult: ToolResultPart = {
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "echo",
			isError: false,
			output: { echo: "> hi" },
			body: { blobHash: blobHash ?? "", mediaType: "text/markdown" },
		};
		expect(second.request.messages).toEqual<LlmMessage[]>([
			{ role: "user", content: text("Q") },
			{
				role: "assistant",
				content: [{ type: "text", text: "Let me check" }, toolCall, toolResult],
			},
		]);
		expect(second.request.toolChoice).toBe("auto");
		expect(second.request.tools).toEqual(first.request.tools);
		expect(second.request.loadBlob?.(blobHash ?? "")).toEqual(
			new TextEncoder().encode("Body of hi"),
		);
		expect(getBlob(db, blobHash ?? "")?.mediaType).toBe("text/markdown");

		second.text("Done");
		second.finish("stop", { inputTokens: 20, outputTokens: 7 });
		await runner.wait(id);

		const content: MessageContent = [
			{ type: "text", text: "Let me check" },
			toolCall,
			toolResult,
			{ type: "text", text: "Done" },
		];
		expect(withStatus(db, getMessage(db, assistantMessageId))).toMatchObject({
			status: "complete",
			content,
		});
		const generation = getGeneration(db, id);
		expect(generation).toMatchObject({
			status: "complete",
			output: content,
		});
		expect(stepTotals(getLlmCalls(db, id))).toEqual({
			finishReason: "stop",
			usage: { inputTokens: 30, outputTokens: 12 },
			elidedToolResults: 0,
		});
		const [call0, call1] = getLlmCalls(db, id);
		expect(call0).toMatchObject({
			startedAt: expect.any(Number),
			finishedAt: expect.any(Number),
			attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
			usage: { inputTokens: 10, outputTokens: 5 },
			providerUsage: { step: 0 },
			finishReason: "tool-calls",
		});
		expect(call1).toMatchObject({
			startedAt: expect.any(Number),
			finishedAt: expect.any(Number),
			attempts: [{ startedAt: 10, finishedAt: 11, status: 200 }],
			usage: { inputTokens: 20, outputTokens: 7 },
			finishReason: "stop",
		});
		const run = getToolRuns(db, id)[0];
		expect(call0?.startedAt).toBeLessThan(run?.startedAt ?? 0);
		expect(run?.startedAt).toBeLessThan(run?.finishedAt ?? 0);
		expect(run?.finishedAt).toBeLessThanOrEqual(call1?.startedAt ?? 0);
		expect(call1?.finishedAt).toBeLessThanOrEqual(generation?.finishedAt ?? 0);

		// Each LLM call keeps the range of the output it wrote and the context
		// it was given, the second with the first one's output.
		const userId = generation?.inputMessageIds.at(-1) ?? "";
		const firstContext = {
			system: [],
			tools: [
				{
					name: "echo",
					description: "Echoes the text.",
					inputSchema: first.request.tools?.[0]?.inputSchema,
				},
			],
			toolChoice: "auto",
			messages: [
				{ role: "user", parts: [{ ref: { message: userId, part: 0 } }] },
			],
		};
		const calls = getLlmCallsWithContext(db, id);
		expect(calls).toEqual([
			expect.objectContaining({
				call: 0,
				outputStart: 0,
				outputEnd: 2,
				context: firstContext,
			}),
			expect.objectContaining({
				call: 1,
				outputStart: 3,
				outputEnd: 4,
				context: {
					...firstContext,
					messages: [
						...firstContext.messages,
						{
							role: "assistant",
							parts: [
								{ ref: { output: 0 } },
								{ ref: { output: 1 } },
								{ ref: { output: 2 } },
							],
						},
					],
				},
			}),
		]);
		expect(calls[0]?.finishedAt).toBeLessThanOrEqual(run?.startedAt ?? 0);
		expect(getToolRuns(db, id)).toEqual([
			{
				seq: 0,
				call: 0,
				toolCallId: "call_1",
				toolName: "echo",
				callPart: 1,
				resultPart: 2,
				startedAt: run?.startedAt,
				finishedAt: run?.finishedAt,
				isError: false,
			},
		]);

		expect(getLlmCallRaw(db, id, 0)).toMatchObject({
			requestBody: '{"step":0}',
			attempts: [{ responseChunks: first.rawData.responseChunks }],
		});
		expect(getLlmCallRaw(db, id, 1)).toMatchObject({
			requestBody: '{"step":1}',
			attempts: [{ responseChunks: second.rawData.responseChunks }],
		});
		expect(getLlmCallRaw(db, id, 2)).toBeUndefined();

		const all = await events;
		expect(all.map((e) => e.type)).toEqual([
			"started",
			"llm-call-start",
			"part-start",
			"delta",
			"delta",
			"part-end",
			"part",
			"usage",
			"part",
			"llm-call-start",
			"part-start",
			"delta",
			"part-end",
			"usage",
			"finished",
		]);
		const data = all.map(({ seq: _, ...event }) => event);
		expect(data[1]).toEqual({
			type: "llm-call-start",
			call: 0,
			elidedToolResults: 0,
		});
		expect(data[2]).toEqual({ type: "part-start", index: 0, partType: "text" });
		expect(data[6]).toEqual({ type: "part", index: 1, part: toolCall });
		expect(data[7]).toEqual({
			type: "usage",
			usage: { inputTokens: 10, outputTokens: 5 },
		});
		expect(data[8]).toEqual({ type: "part", index: 2, part: toolResult });
		expect(data[9]).toEqual({
			type: "llm-call-start",
			call: 1,
			elidedToolResults: 0,
		});
		// Part indices of the second step continue after the first step's.
		expect(data[10]).toEqual({
			type: "part-start",
			index: 3,
			partType: "text",
		});
		expect(data[11]).toEqual({ type: "delta", index: 3, text: "Done" });
		expect(data[12]).toEqual({ type: "part-end", index: 3 });
		expect(data[13]).toEqual({
			type: "usage",
			usage: { inputTokens: 30, outputTokens: 12 },
		});
		expect(data[14]).toEqual({
			type: "finished",
			finishReason: "stop",
			usage: { inputTokens: 30, outputTokens: 12 },
			content,
		});
	});

	it("runs the calls of a step in parallel and keeps their order", async () => {
		const { id, assistantMessageId } = post({ tools: { gate: {} } });
		const first = await llm.next();
		first.toolCall("call_a", "gate", { id: "a" });
		first.toolCall("call_b", "gate", { id: "b" });
		first.finish("tool-calls");
		await settle();
		expect(gateStarts).toEqual(["a", "b"]);

		openGate("b");
		await settle();
		expect(llm.streams).toHaveLength(1);
		openGate("a");
		const second = await llm.next();
		const results = second.request.messages
			.at(-1)
			?.content.filter((part) => part.type === "tool-result")
			.map((part) => part.toolCallId);
		expect(results).toEqual(["call_a", "call_b"]);
		second.text("ok");
		second.finish();
		await runner.wait(id);

		expect(
			getMessage(db, assistantMessageId)?.content.map((part) =>
				part.type === "tool-call" || part.type === "tool-result"
					? `${part.type}:${part.toolCallId}`
					: part.type,
			),
		).toEqual([
			"tool-call:call_a",
			"tool-call:call_b",
			"tool-result:call_a",
			"tool-result:call_b",
			"text",
		]);
		const runs = getToolRuns(db, id);
		expect(runs.map((r) => [r.call, r.toolCallId])).toEqual([
			[0, "call_a"],
			[0, "call_b"],
		]);
		const [runA, runB] = runs;
		// Both started before either finished; b finished first.
		expect(runB?.startedAt).toBeLessThan(runA?.finishedAt ?? 0);
		expect(runB?.finishedAt).toBeLessThan(runA?.finishedAt ?? 0);
	});

	it("counts the tokens of a call's output while its tools run", async () => {
		const { id } = post({ tools: { gate: {} } });
		const first = await llm.next();
		first.text("Fetching");
		first.toolCall("call_1", "gate", { id: "a" });
		first.finish("tool-calls", { inputTokens: 40, outputTokens: 40 });
		await settle();
		expect(gateStarts).toEqual(["a"]);

		const tokens = await getLlmCallTokens(db, id, 0);
		expect(tokens?.output?.parts).toEqual([
			expect.any(Number),
			expect.any(Number),
		]);
	});

	it("forbids tool calls in the last step", async () => {
		const { id, assistantMessageId } = post({
			tools: { echo: {} },
			maxSteps: 2,
		});
		const first = await llm.next();
		expect(first.request.toolChoice).toBe("auto");
		first.toolCall("call_1", "echo", { text: "a" });
		first.finish("tool-calls");
		const second = await llm.next();
		expect(second.request.toolChoice).toBe("none");
		expect(second.request.tools).toHaveLength(1);
		// A call made anyway is not run and ends the generation.
		second.toolCall("call_2", "echo", { text: "b" });
		second.finish("tool-calls");
		await runner.wait(id);
		expect(llm.streams).toHaveLength(2);
		expect(getGeneration(db, id)?.status).toBe("complete");
		expect(stepTotals(getLlmCalls(db, id)).finishReason).toBe("tool-calls");
		expect(
			getMessage(db, assistantMessageId)?.content.map((part) => part.type),
		).toEqual(["tool-call", "tool-result", "tool-call"]);
		expect(getToolRuns(db, id).map((run) => run.call)).toEqual([0]);
	});

	it("allows 8 steps by default", async () => {
		const { id } = post({ tools: { echo: {} } });
		for (let step = 0; step < 8; step++) {
			const stream = await llm.next();
			expect(stream.request.toolChoice).toBe(step === 7 ? "none" : "auto");
			if (step < 7) {
				stream.toolCall(`call_${step}`, "echo", { text: String(step) });
				stream.finish("tool-calls");
			} else {
				stream.text("done");
				stream.finish();
			}
		}
		await runner.wait(id);
		expect(getLlmCalls(db, id)).toHaveLength(8);
		expect(llm.streams).toHaveLength(8);
	});

	it("aborts while tools run and keeps the parts so far", async () => {
		const { id, assistantMessageId } = post({ tools: { gate: {} } });
		const events = collect(runner.events(id));
		const first = await llm.next();
		first.text("Fetching");
		first.toolCall("call_1", "gate", { id: "never" });
		first.finish("tool-calls");
		await settle();
		expect(gateStarts).toEqual(["never"]);

		// Progress is saved while the tool runs.
		vi.advanceTimersByTime(1000);
		expect(getMessage(db, assistantMessageId)?.content).toEqual([
			{ type: "text", text: "Fetching" },
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "gate",
				input: { id: "never" },
			},
		]);
		expect(getLlmCalls(db, id)).toEqual([
			expect.objectContaining({ finishReason: "tool-calls" }),
		]);
		expect(getToolRuns(db, id)).toEqual([
			{
				seq: 0,
				call: 0,
				toolCallId: "call_1",
				toolName: "gate",
				callPart: 1,
				startedAt: expect.any(Number),
			},
		]);
		expect(getLlmCallRaw(db, id, 0)).toMatchObject({
			requestBody: '{"mock":true}',
		});

		// The gate tool ignores the signal; the abort still ends the generation.
		expect(runner.abort(id)).toBe(true);
		await runner.wait(id);
		const content = [
			{ type: "text", text: "Fetching" },
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "gate",
				input: { id: "never" },
			},
		];
		expect(withStatus(db, getMessage(db, assistantMessageId))).toMatchObject({
			status: "aborted",
			content,
		});
		expect(getGeneration(db, id)).toMatchObject({
			status: "aborted",
			output: content,
		});
		expect(getLlmCalls(db, id)[0]?.finishedAt).toEqual(expect.any(Number));
		expect(llm.streams).toHaveLength(1);
		expect((await events).at(-1)).toMatchObject({ type: "aborted", content });
	});

	it("passes tool failures to the model and fails on a stream error", async () => {
		const { id, assistantMessageId } = post({ tools: { fail: {} } });
		const events = collect(runner.events(id));
		const first = await llm.next();
		first.toolCall("call_1", "fail", {});
		first.finish("tool-calls");
		const second = await llm.next();
		const result = {
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "fail",
			isError: true,
			output: { error: "tool_failed", message: "boom" },
		};
		expect(second.request.messages.at(-1)?.content.at(-1)).toEqual(result);
		second.text("Partial");
		second.fail({
			code: "stream_error",
			message: "Connection lost",
			retryable: false,
		});
		await runner.wait(id);

		const content = [
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "fail",
				input: {},
			},
			result,
			{ type: "text", text: "Partial" },
		];
		expect(withStatus(db, getMessage(db, assistantMessageId))).toMatchObject({
			status: "error",
			content,
		});
		const generation = getGeneration(db, id);
		expect(generation).toMatchObject({ status: "error", output: content });
		expect(generation?.error).toEqual({
			code: "stream_error",
			message: "Connection lost",
		});
		const calls = getLlmCalls(db, id);
		expect(getToolRuns(db, id)).toEqual([
			expect.objectContaining({ call: 0, toolCallId: "call_1", isError: true }),
		]);
		expect(calls[1]?.finishReason).toBeUndefined();
		expect(stepTotals(calls).finishReason).toBeNull();
		expect(getLlmCallRaw(db, id, 1)).toBeDefined();
		expect(llm.streams).toHaveLength(2);
		expect((await events).at(-1)).toMatchObject({
			type: "error",
			error: { code: "stream_error" },
			content,
		});
	});

	it("does not run the tools of a response cut off before its end", async () => {
		const execute = vi.fn(async () => ({ output: {} }));
		const webFetch = defineTool({
			name: "web_fetch",
			description: "Fetches a page.",
			inputSchema: z.strictObject({ url: z.string() }),
			optionsSchema: z.strictObject({}),
			execute,
		});
		const mock = mockFetch([
			{
				kind: "stream",
				// Without message_delta and message_stop.
				chunks: sseChunks(anthropicToolCallStream.slice(0, -2)),
			},
		]);
		const anthropic: Config = {
			...config,
			providers: { mock: { type: "anthropic" } },
		};
		({ runner, conversations } = createRunner({
			config: { getConfig: () => structuredClone(anthropic) },
			providers: testProviders(() => anthropic),
			streamLlm: (request) => streamLlm(request, { fetch: mock.fetch }),
			tools: createToolRegistry([webFetch]),
		}));
		const { id, assistantMessageId } = post({
			params: { maxOutputTokens: 1024 },
			tools: { web_fetch: {} },
		});
		await runner.wait(id);

		const content = [
			{ type: "text", text: "Fetching." },
			expect.objectContaining({ type: "tool-call", toolCallId: "toolu_01" }),
		];
		expect(withStatus(db, getMessage(db, assistantMessageId))).toMatchObject({
			status: "error",
			content,
		});
		expect(getGeneration(db, id)).toMatchObject({
			status: "error",
			error: { code: "stream_error" },
			output: content,
		});
		expect(execute).not.toHaveBeenCalled();
		expect(getToolRuns(db, id)).toEqual([]);
		expect(mock.calls).toHaveLength(1);
	});

	it("fails with invalid_settings before calling the LLM", async () => {
		const { id, assistantMessageId } = post({
			tools: { missing: {}, echo: { prefix: 1 } },
		});
		await runner.wait(id);
		expect(llm.streams).toHaveLength(0);
		const generation = getGeneration(db, id);
		expect(generation).toMatchObject({
			status: "error",
			output: [],
			toolOptions: null,
		});
		expect(getLlmCalls(db, id)).toEqual([]);
		expect(getToolRuns(db, id)).toEqual([]);
		expect(
			listGenerations(db, { conversationId }).items.map((g) => [
				g.id,
				g.attemptCount,
				g.usage,
				g.finishReason,
			]),
		).toEqual([[id, 0, null, null]]);
		expect(generation?.error).toEqual({
			code: "invalid_settings",
			message: expect.stringContaining("tools.missing: Unknown tool: missing"),
			details: {
				issues: [
					{ path: ["tools", "missing"], message: "Unknown tool: missing" },
					{ path: ["tools", "echo", "prefix"], message: expect.any(String) },
				],
			},
		});
		expect(withStatus(db, getMessage(db, assistantMessageId))?.status).toBe(
			"error",
		);
	});

	it("records one LLM call for a generation without tools", async () => {
		const { id } = post({});
		const events = collect(runner.events(id));
		const stream = await llm.next();
		expect(stream.request.tools).toBeUndefined();
		expect(stream.request.toolChoice).toBeUndefined();
		stream.text("Hi");
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.toolOptions).toBeNull();
		expect(getLlmCallsWithContext(db, id)).toEqual([
			{
				call: 0,
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
				usage: { inputTokens: 1, outputTokens: 2 },
				finishReason: "stop",
				outputStart: 0,
				outputEnd: 1,
				context: expect.objectContaining({ tools: [] }),
				elidedToolResults: 0,
			},
		]);
		expect(getToolRuns(db, id)).toEqual([]);
		expect((await events).filter((e) => e.type === "llm-call-start")).toEqual([
			{ seq: 2, type: "llm-call-start", call: 0, elidedToolResults: 0 },
		]);
	});
});

describe("request bodies after a reply with tools, without enabled tools", () => {
	const googleTextStream: SseEvent[] = [
		{
			data: {
				candidates: [
					{ content: { parts: [{ text: "Hi" }] }, finishReason: "STOP" },
				],
			},
		},
	];
	const providers: {
		type: "anthropic" | "openai" | "google";
		response: SseEvent[];
		webSearch: JsonObject;
		choice: JsonObject;
	}[] = [
		{
			type: "anthropic",
			response: anthropicTextStream,
			webSearch: { type: "web_search_20250305", name: "web_search" },
			choice: { tool_choice: { type: "none" } },
		},
		{
			type: "openai",
			response: openaiResponsesStream,
			webSearch: { type: "web_search" },
			choice: { tool_choice: "none" },
		},
		{
			type: "google",
			response: googleTextStream,
			webSearch: { google_search: {} },
			choice: { toolConfig: { functionCallingConfig: { mode: "NONE" } } },
		},
	];

	// The body sent for a message after a reply that called echo.
	async function sentBody(
		{ type, response }: (typeof providers)[number],
		extraBody: JsonObject,
	): Promise<JsonObject> {
		const mock = mockFetch([{ kind: "stream", chunks: sseChunks(response) }]);
		const current: Config = { ...config, providers: { mock: { type } } };
		await runner.close();
		({ runner, conversations } = createRunner({
			config: { getConfig: () => structuredClone(current) },
			providers: testProviders(() => current),
			streamLlm: (request) => streamLlm(request, { fetch: mock.fetch }),
		}));
		const user = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Q"),
		});
		const reply = addMessage(db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: [
				{
					type: "tool-call",
					toolCallId: "call_1",
					toolName: "echo",
					input: { text: "hi" },
				},
				{
					type: "tool-result",
					toolCallId: "call_1",
					toolName: "echo",
					isError: false,
					output: { echo: "hi" },
				},
				{ type: "text", text: "Done" },
			],
		});
		const { id } = post(
			{ params: { maxOutputTokens: 1024 }, extraBody },
			reply.id,
		);
		await runner.wait(id);
		expect(getGeneration(db, id)?.status).toBe("complete");
		expect(mock.calls).toHaveLength(1);
		return JsonObjectSchema.parse(JSON.parse(mock.calls[0]?.body ?? ""));
	}

	it.each(providers)(
		"keep the tools of extraBody usable ($type)",
		async (provider) => {
			const body = await sentBody(provider, { tools: [provider.webSearch] });
			expect(body.tools).toEqual([provider.webSearch]);
			expect(body).not.toHaveProperty("tool_choice");
			expect(body).not.toHaveProperty("toolConfig");
			expect(JSON.stringify(body)).toContain("echo");
		},
	);

	it.each(providers)(
		"define the tools of earlier calls with another extraBody ($type)",
		async (provider) => {
			const body = await sentBody(provider, { custom: true });
			expect(body).toMatchObject({ custom: true, ...provider.choice });
			expect(JSON.stringify(body.tools)).toContain("Echoes the text.");
		},
	);
});

describe("tool call IDs", () => {
	const NEW_ID = /^call_[0-9a-f]{32}$/;

	// The calls (ID and text) and results (ID and echoed text) as sent to the
	// provider, message by message.
	async function sentToolParts({ messages, loadBlob }: LlmRequest) {
		const sent = await toModelMessages(messages, { loadBlob });
		return sent.flatMap(({ role, content }) => {
			if (typeof content === "string") return [];
			const parts = content.flatMap((part) => {
				if (part.type === "tool-call") return [[part.toolCallId, part.input]];
				if (part.type !== "tool-result") return [];
				return [
					[
						part.toolCallId,
						part.output.type === "text"
							? JSON.parse(part.output.value.split("\n\n")[0] ?? "")
							: undefined,
					],
				];
			});
			return parts.length === 0 ? [] : [{ role, parts }];
		});
	}

	function toolCallIds(messageId: string) {
		return (getMessage(db, messageId)?.content ?? []).flatMap((part) =>
			part.type === "tool-call" ? [part.toolCallId] : [],
		);
	}

	it("replaces an ID used by an earlier step", async () => {
		const { id, assistantMessageId } = post({ tools: { echo: {} } });
		const events = collect(runner.events(id));
		const first = await llm.next();
		first.toolCall("call_0", "echo", { text: "one" });
		first.finish("tool-calls");
		const second = await llm.next();
		second.toolCall("call_0", "echo", { text: "two" });
		second.finish("tool-calls");
		const third = await llm.next();
		third.text("Done");
		third.finish();
		await runner.wait(id);

		const ids = toolCallIds(assistantMessageId);
		expect(ids).toEqual(["call_0", expect.stringMatching(NEW_ID)]);
		expect(await sentToolParts(third.request)).toEqual([
			{ role: "assistant", parts: [[ids[0], { text: "one" }]] },
			{ role: "tool", parts: [[ids[0], { echo: "one" }]] },
			{ role: "assistant", parts: [[ids[1], { text: "two" }]] },
			{ role: "tool", parts: [[ids[1], { echo: "two" }]] },
		]);
		expect(getGeneration(db, id)?.status).toBe("complete");
		expect(getToolRuns(db, id).map((run) => run.toolCallId)).toEqual(ids);
		expect(
			(await events).flatMap((event) =>
				event.type === "part" && event.part.type === "tool-call"
					? [event.part.toolCallId]
					: [],
			),
		).toEqual(ids);
		// The raw data keeps the ID as received.
		const raw = getLlmCallRaw(db, id, 1)?.attempts[0]?.responseChunks;
		expect(raw?.[0]?.data).toContain('"toolCallId":"call_0"');
	});

	it("replaces an ID repeated within a response", async () => {
		const { id, assistantMessageId } = post({ tools: { echo: {} } });
		const first = await llm.next();
		first.toolCall("call_0", "echo", { text: "one" });
		first.toolCall("call_0", "echo", { text: "two" });
		first.finish("tool-calls");
		const second = await llm.next();
		second.finish();
		await runner.wait(id);

		const ids = toolCallIds(assistantMessageId);
		expect(ids).toEqual(["call_0", expect.stringMatching(NEW_ID)]);
		expect(await sentToolParts(second.request)).toEqual([
			{
				role: "assistant",
				parts: [
					[ids[0], { text: "one" }],
					[ids[1], { text: "two" }],
				],
			},
			{
				role: "tool",
				parts: [
					[ids[0], { echo: "one" }],
					[ids[1], { echo: "two" }],
				],
			},
		]);
		expect(getGeneration(db, id)?.status).toBe("complete");
	});

	it("replaces only the IDs used by the input messages", async () => {
		const earlier = post({ tools: { echo: {} } });
		const first = await llm.next();
		first.toolCall("call_0", "echo", { text: "one" });
		first.finish("tool-calls");
		(await llm.next()).finish();
		await runner.wait(earlier.id);

		const { id, assistantMessageId } = post({}, earlier.assistantMessageId);
		const second = await llm.next();
		second.toolCall("call_0", "echo", { text: "two" });
		second.toolCall("call_1", "echo", { text: "three" });
		second.finish("tool-calls");
		const last = await llm.next();
		last.finish();
		await runner.wait(id);

		expect(toolCallIds(earlier.assistantMessageId)).toEqual(["call_0"]);
		const ids = toolCallIds(assistantMessageId);
		expect(ids).toEqual([expect.stringMatching(NEW_ID), "call_1"]);
		expect(await sentToolParts(last.request)).toEqual([
			{ role: "assistant", parts: [["call_0", { text: "one" }]] },
			{ role: "tool", parts: [["call_0", { echo: "one" }]] },
			{
				role: "assistant",
				parts: [
					[ids[0], { text: "two" }],
					["call_1", { text: "three" }],
				],
			},
			{
				role: "tool",
				parts: [
					[ids[0], { echo: "two" }],
					["call_1", { echo: "three" }],
				],
			},
		]);
		expect(getGeneration(db, id)?.status).toBe("complete");
	});
});

describe("source IDs", () => {
	function sourceIds(content: MessageContent | undefined): string[][] {
		return (content ?? []).flatMap((part) =>
			part.type === "tool-result"
				? [(part.sources ?? []).map(({ sourceId }) => sourceId)]
				: [],
		);
	}

	it("differ between parallel calls, steps and replies", async () => {
		const settings = { tools: { sources: {} } };
		const { id, assistantMessageId } = post(settings);
		const first = await llm.next();
		first.toolCall("call_a", "sources", { id: "a" });
		first.toolCall("call_b", "sources", { id: "b" });
		first.finish("tool-calls");
		await settle();
		// The numbers follow the order of the calls, not that of the results.
		openGate("b");
		await settle();
		openGate("a");
		const second = await llm.next();
		second.toolCall("call_c", "sources", {});
		second.finish("tool-calls");
		const third = await llm.next();
		third.text("Done");
		third.finish();
		await runner.wait(id);
		expect(sourceIds(getMessage(db, assistantMessageId)?.content)).toEqual([
			["turn0search0", "turn0search1"],
			["turn1search0", "turn1search1"],
			["turn2search0", "turn2search1"],
		]);

		const next = post(settings, assistantMessageId);
		const fourth = await llm.next();
		fourth.toolCall("call_d", "sources", {});
		fourth.finish("tool-calls");
		const fifth = await llm.next();
		fifth.text("Done");
		fifth.finish();
		await runner.wait(next.id);
		expect(sourceIds(getMessage(db, next.assistantMessageId)?.content)).toEqual(
			[["turn3search0", "turn3search1"]],
		);
	});

	it("go on from those of an imported reply", async () => {
		const user = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Q"),
		});
		const reply = addMessage(db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: [
				{ type: "text", text: `A claim. ${citeMarker(["turn5search0"])}` },
				{ type: "source", sourceId: "turn5search0", title: "Imported" },
			],
		});
		const { id, assistantMessageId } = post(
			{ tools: { sources: {} } },
			reply.id,
		);
		const first = await llm.next();
		first.toolCall("call_1", "sources", {});
		first.finish("tool-calls");
		const second = await llm.next();
		second.text("Done");
		second.finish();
		await runner.wait(id);
		expect(sourceIds(getMessage(db, assistantMessageId)?.content)).toEqual([
			["turn6search0", "turn6search1"],
		]);
	});

	it("start at 0 after results recorded without sources, sent as before", async () => {
		const user = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Q"),
		});
		const content: MessageContent = [
			{ type: "tool-call", toolCallId: "old", toolName: "echo", input: {} },
			{
				type: "tool-result",
				toolCallId: "old",
				toolName: "echo",
				isError: false,
				output: { echo: "hi" },
			},
		];
		const reply = addMessage(db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content,
		});
		const { id, assistantMessageId } = post(
			{ tools: { sources: {} } },
			reply.id,
		);
		const first = await llm.next();
		expect(first.request.messages[1]).toEqual({ role: "assistant", content });
		first.toolCall("call_1", "sources", {});
		first.finish("tool-calls");
		const second = await llm.next();
		second.text("Done");
		second.finish();
		await runner.wait(id);
		expect(sourceIds(getMessage(db, assistantMessageId)?.content)).toEqual([
			["turn0search0", "turn0search1"],
		]);
	});
});

describe("tool options from config.json", () => {
	let current: Config;

	beforeEach(async () => {
		current = {
			...structuredClone(config),
			tools: {
				echo: { options: { prefix: "cfg> ", suffix: "!" } },
				fail: { apiKey: { env: "KEY" } },
			},
		};
		await runner.close();
		({ runner, conversations } = createRunner({
			config: { getConfig: () => current },
		}));
	});

	async function echoOutput(stream: MockLlmStream) {
		stream.toolCall("call_1", "echo", { text: "hi" });
		stream.finish("tool-calls");
		const next = await llm.next();
		const result = next.request.messages
			.at(-1)
			?.content.find((part) => part.type === "tool-result");
		next.text("Done");
		next.finish();
		return result?.type === "tool-result" ? result.output : undefined;
	}

	it("runs the tools with the defaults of config.json", async () => {
		const { id } = post({ tools: { echo: {} } });
		const first = await llm.next();
		expect(first.request.tools?.map((tool) => tool.name)).toEqual(["echo"]);
		expect(getGeneration(db, id)?.toolOptions).toEqual({
			echo: { prefix: "cfg> ", suffix: "!" },
		});
		expect(await echoOutput(first)).toEqual({ echo: "cfg> hi!" });
		await runner.wait(id);
		expect(getGeneration(db, id)).toMatchObject({
			status: "complete",
			settings: { tools: { echo: {} } },
			toolOptions: { echo: { prefix: "cfg> ", suffix: "!" } },
		});
	});

	it("applies the settings over the defaults", async () => {
		const { id } = post({ tools: { echo: { prefix: "> " } } });
		expect(await echoOutput(await llm.next())).toEqual({ echo: "> hi!" });
		await runner.wait(id);
	});

	it("keeps the options resolved at the start when config.json changes", async () => {
		const { id } = post({ tools: { echo: {} } });
		const first = await llm.next();
		current = {
			...current,
			tools: { echo: { options: { prefix: "new> " } } },
		};
		expect(await echoOutput(first)).toEqual({ echo: "cfg> hi!" });
		await runner.wait(id);
		expect(getGeneration(db, id)?.toolOptions).toEqual({
			echo: { prefix: "cfg> ", suffix: "!" },
		});
	});

	it("records the schema's defaults without config.json defaults", async () => {
		current = { ...current, tools: {} };
		const { id } = post({ tools: { echo: {}, fail: {} } });
		await llm.next();
		expect(getGeneration(db, id)?.toolOptions).toEqual({
			echo: { suffix: "" },
			fail: {},
		});
	});

	it("fails with invalid_settings on invalid defaults", async () => {
		current = { ...current, tools: { echo: { options: { prefix: 1 } } } };
		const { id } = post({ tools: { echo: {} } });
		await runner.wait(id);
		expect(llm.streams).toHaveLength(0);
		expect(getGeneration(db, id)?.toolOptions).toBeNull();
		expect(getGeneration(db, id)?.error).toEqual({
			code: "invalid_settings",
			message: expect.stringContaining(
				"Invalid default in config.json (tools.echo.options)",
			),
			details: {
				issues: [
					{
						path: ["tools", "echo", "prefix"],
						message: expect.stringContaining("Invalid default in config.json"),
					},
				],
			},
		});
	});
});

describe("title generation after a reply with tools", () => {
	it("gets neither tools nor tool parts", async () => {
		const untitled = createConversation(db, { now: 2 }).id;
		const result = conversations.postMessages({
			conversationId: untitled,
			parentId: null,
			message: { role: "user", content: text("Summarize") },
			generate: { patch: { tools: { echo: {} } } },
		});
		const first = await llm.next();
		first.toolCall("call_1", "echo", { text: "page" });
		first.finish("tool-calls");
		const second = await llm.next();
		second.text("Summary");
		second.finish();
		await runner.wait(result.generation?.id ?? "");

		const title = await llm.next();
		expect(title.request.settings.tools).toEqual({ echo: {} });
		expect(title.request.tools).toBeUndefined();
		expect(title.request.toolChoice).toBeUndefined();
		expect(title.request.messages).toEqual([
			{ role: "user", content: text("Summarize") },
			{ role: "assistant", content: text("Summary") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
		title.text("Title");
		title.finish();
		await runner.idle();
		const titleGeneration = db
			.select()
			.from(generations)
			.all()
			.find((g) => g.purpose === "title");
		expect(titleGeneration).toMatchObject({
			status: "complete",
			toolOptions: null,
		});
	});
});

describe("tool cache", () => {
	it("lets a later generation reuse a page fetched by an earlier one", async () => {
		const toolFetch = vi.fn<ToolFetch>(
			async () =>
				new Response("page text", {
					status: 200,
					headers: { "content-type": "text/plain" },
				}),
		);
		const { runner: fetching, conversations } = createRunner({
			tools: createToolRegistry([createWebFetchTool()]),
			toolFetch,
		});
		const fetchPage = async () => {
			const result = conversations.postMessages({
				conversationId,
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: { patch: { tools: { web_fetch: {} } } },
			});
			const id = result.generation?.id ?? "";
			const first = await llm.next();
			first.toolCall("call_1", "web_fetch", { url: "https://example.com/" });
			first.finish("tool-calls");
			const second = await llm.next();
			const sent = second.request.messages.at(-1)?.content.at(-1);
			second.text("Done");
			second.finish();
			await fetching.wait(id);
			return sent?.type === "tool-result" ? sent.output : undefined;
		};

		try {
			expect(await fetchPage()).toMatchObject({ cached: false });
			expect(await fetchPage()).toMatchObject({ cached: true });
			expect(toolFetch).toHaveBeenCalledTimes(1);
		} finally {
			await fetching.close();
		}
	});
	it("fetches again once the blobs of the cache were deleted with a purged conversation", async () => {
		const toolFetch = vi.fn<ToolFetch>(async (url) =>
			url === KAGI_SEARCH_URL
				? Response.json({
						data: { search: [{ url: "https://example.com/", title: "R" }] },
					})
				: new Response("page text", {
						status: 200,
						headers: { "content-type": "text/plain" },
					}),
		);
		const { runner: fetching, conversations } = createRunner({
			tools: createToolRegistry([createWebFetchTool(), createKagiSearchTool()]),
			toolFetch,
			providers: testProviders(() => config, {
				toolApiKey: async () => "kagi-key",
			}),
		});
		const useTools = async (inConversation: string) => {
			const result = conversations.postMessages({
				conversationId: inConversation,
				parentId: null,
				message: { role: "user", content: text("Q") },
				// One result is enough, so the search reads a single page.
				generate: {
					patch: { tools: { web_fetch: {}, kagi_search: { limit: 1 } } },
				},
			});
			const id = result.generation?.id ?? "";
			const first = await llm.next();
			first.toolCall("call_1", "web_fetch", { url: "https://example.com/" });
			first.toolCall("call_2", "kagi_search", { query: "example" });
			first.finish("tool-calls");
			const second = await llm.next();
			const sent = second.request.messages.at(-1)?.content ?? [];
			second.text("Done");
			second.finish();
			await fetching.wait(id);
			return sent.flatMap((part) =>
				part.type === "tool-result"
					? [{ isError: part.isError, output: part.output, raw: part.raw }]
					: [],
			);
		};

		try {
			const first = await useTools(conversationId);
			expect(first).toMatchObject([
				{ isError: false, output: { cached: false } },
				{ isError: false, output: { cached: false } },
			]);
			softDeleteConversation(db, conversationId);
			await conversations.purge(conversationId);
			for (const result of first) {
				expect(getBlob(db, result.raw?.blobHash ?? "")).toBeUndefined();
			}

			const other = createConversation(db, { title: "Other" }).id;
			expect(await useTools(other)).toMatchObject([
				{ isError: false, output: { cached: false } },
				{ isError: false, output: { cached: false } },
			]);
			expect(toolFetch).toHaveBeenCalledTimes(4);
		} finally {
			await fetching.close();
		}
	});
});

describe("tool API keys", () => {
	it("resolves and invalidates a tool's key by the tool's name", async () => {
		const keyTool = defineTool({
			name: "keyed",
			description: "Uses its API key.",
			inputSchema: z.strictObject({}),
			optionsSchema: z.strictObject({}),
			async execute(_input, _options, ctx) {
				const key = await ctx.apiKey();
				ctx.invalidateApiKey();
				return { output: { hasKey: key === "tool-key" } };
			},
		});
		const requested: string[] = [];
		const invalidated: string[] = [];
		const { runner: keyed, conversations } = createRunner({
			tools: createToolRegistry([keyTool]),
			providers: testProviders(() => config, {
				toolApiKey: async (tool) => {
					requested.push(tool);
					return tool === "keyed" ? "tool-key" : undefined;
				},
				invalidateToolApiKey: (tool) => {
					invalidated.push(tool);
				},
			}),
		});
		try {
			const result = conversations.postMessages({
				conversationId,
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: { patch: { tools: { keyed: {} } } },
			});
			const id = result.generation?.id ?? "";
			const first = await llm.next();
			first.toolCall("call_1", "keyed", {});
			first.finish("tool-calls");
			const second = await llm.next();
			const sent = second.request.messages.at(-1)?.content.at(-1);
			second.text("Done");
			second.finish();
			await keyed.wait(id);
			expect(sent).toMatchObject({
				type: "tool-result",
				isError: false,
				output: { hasKey: true },
			});
			expect(requested).toEqual(["keyed"]);
			expect(invalidated).toEqual(["keyed"]);
		} finally {
			await keyed.close();
		}
	});
});
