import {
	type Config,
	type JsonObject,
	JsonObjectSchema,
	type MessageContent,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { createConversation, getConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getLlmCalls, getToolRuns } from "../db/generation-records.ts";
import { getGeneration, listGenerations } from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import { streamLlm } from "../llm/adapter.ts";
import { anthropicTextStream } from "../llm/anthropic-fixtures.ts";
import {
	openaiFailedWebSearchStream,
	openaiResponsesStream,
	openaiSearchAction,
	openaiWebSearchStream,
	openaiWebSearchText,
	openaiWebSearchToolCallStream,
} from "../llm/openai-fixtures.ts";
import {
	type MockResponse,
	mockFetch,
	type SseEvent,
	sseChunks,
} from "../llm/test-helpers.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import { createToolRegistry } from "../tools/registry.ts";
import { defineTool } from "../tools/types.ts";
import { webSearchTool } from "../tools/web-search.ts";
import type { GenerationRunner } from "./runner.ts";
import {
	type MockLlm,
	mockLlm,
	settle,
	testProviders,
	withStatus,
} from "./test-helpers.ts";

const config: Config = {
	providers: {
		main: { type: "chatgpt" },
		openai: { type: "openai" },
		anthropic: { type: "anthropic" },
	},
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: { provider: "main", model: "gpt-6-luna" },
		},
		{
			id: "titles",
			name: "Titles",
			settings: {
				provider: "anthropic",
				model: "small",
				tools: { web_search: {} },
			},
		},
	],
	defaultPresetId: "preset-1",
};

let executed: string[];
const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({ text: z.string() }),
	optionsSchema: z.strictObject({}),
	async execute({ text }) {
		executed.push(text);
		return { output: { echo: text } };
	},
});

const search = { web_search: {} };
const searchCall = {
	type: "tool-call",
	toolCallId: "ws_1",
	toolName: "web_search",
	input: {},
	providerExecuted: true,
};
const searchResult = {
	type: "tool-result",
	toolCallId: "ws_1",
	toolName: "web_search",
	isError: false,
	output: {
		action: { type: "search", queries: openaiSearchAction.queries },
		sources: openaiSearchAction.sources,
	},
	providerExecuted: true,
};
// The items as sent back to OpenAI.
const searchItem = {
	type: "web_search_call",
	id: "ws_1",
	status: "completed",
	action: openaiSearchAction,
};
const openPageItem = {
	type: "web_search_call",
	id: "ws_2",
	status: "completed",
	action: { type: "open_page", url: "https://nodejs.org/en/download" },
};

let db: Db;
let responses: MockResponse[];
let mock: ReturnType<typeof mockFetch>;
// Used instead of the real adapter while set.
let hand: MockLlm | undefined;
let runner: GenerationRunner;
let conversations: Conversations;
let current: Config;
let conversationId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	executed = [];
	responses = [];
	mock = mockFetch(responses);
	hand = undefined;
	current = structuredClone(config);
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(current) },
		providers: testProviders(() => current, { apiKey: async () => "key" }),
		streamLlm: (request) =>
			hand === undefined
				? streamLlm(request, { fetch: mock.fetch })
				: hand.streamLlm(request),
		tools: createToolRegistry([echoTool, webSearchTool]),
		logger: { warn: () => {} },
	}));
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

function respond(...streams: SseEvent[][]): void {
	for (const stream of streams) {
		responses.push({ kind: "stream", chunks: sseChunks(stream) });
	}
}

function post(settings: JsonObject, parentId: string | null = null) {
	const { generation } = conversations.postMessages({
		conversationId,
		parentId,
		message: { role: "user", content: [{ type: "text", text: "Q" }] },
		generate: { patch: settings },
	});
	if (generation === undefined) throw new Error("no generation");
	return generation;
}

async function reply(settings: JsonObject, parentId: string | null = null) {
	const { id, assistantMessageId } = post(settings, parentId);
	await runner.wait(id);
	const generation = getGeneration(db, id);
	const content: MessageContent =
		getMessage(db, assistantMessageId)?.content ?? [];
	return { id, messageId: assistantMessageId, generation, content };
}

function body(index = -1): JsonObject {
	return JsonObjectSchema.parse(JSON.parse(mock.calls.at(index)?.body ?? ""));
}

describe("a hosted tool", () => {
	it("is recorded in order and needs neither a run nor another step", async () => {
		respond(openaiWebSearchStream);
		const { id, generation, content } = await reply({
			tools: { web_search: { country: "JP" } },
		});
		expect(generation).toMatchObject({
			status: "complete",
			toolOptions: { web_search: { country: "JP" } },
		});
		expect(content).toEqual([
			searchCall,
			searchResult,
			{ ...searchCall, toolCallId: "ws_2" },
			{
				...searchResult,
				toolCallId: "ws_2",
				output: { action: { type: "openPage", url: openPageItem.action.url } },
			},
			expect.objectContaining({ type: "text", text: openaiWebSearchText }),
		]);
		expect(mock.calls).toHaveLength(1);
		expect(getToolRuns(db, id)).toEqual([]);
		expect(getLlmCallsWithContext(db, id)).toMatchObject([
			{
				outputStart: 0,
				outputEnd: 5,
				finishReason: "stop",
				context: {
					tools: [
						{ name: "web_search", hosted: { options: { country: "JP" } } },
					],
					toolChoice: "auto",
				},
			},
		]);
	});

	it("runs next to a function, which alone is executed", async () => {
		respond(
			openaiWebSearchToolCallStream("echo", { text: "hi" }),
			openaiResponsesStream,
		);
		const { id, generation, content } = await reply({
			tools: { ...search, echo: {} },
		});
		expect(generation?.status).toBe("complete");
		expect(executed).toEqual(["hi"]);
		expect(getToolRuns(db, id)).toMatchObject([
			{ toolName: "echo", callPart: 2, resultPart: 3 },
		]);
		expect(content.slice(0, 2)).toEqual([searchCall, searchResult]);
		expect(mock.calls).toHaveLength(2);
		expect(body().input).toEqual([
			expect.objectContaining({ role: "user" }),
			searchItem,
			expect.objectContaining({
				type: "function_call",
				call_id: "call_1",
				name: "echo",
			}),
			{
				type: "function_call_output",
				call_id: "call_1",
				output: '{"echo":"hi"}',
			},
		]);
	});

	it("is an unknown tool when called as a function", async () => {
		respond(
			openaiWebSearchToolCallStream("web_search", { query: "x" }),
			openaiResponsesStream,
		);
		const { generation, content } = await reply({ tools: search });
		expect(generation?.status).toBe("complete");
		expect(content[2]).not.toHaveProperty("providerExecuted");
		expect(content[3]).toEqual({
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "web_search",
			isError: true,
			output: {
				error: "unknown_tool",
				message: "Unknown tool: web_search. Available tools: (none)",
			},
		});
		expect(body().input).toEqual([
			expect.objectContaining({ role: "user" }),
			searchItem,
			expect.objectContaining({ type: "function_call", call_id: "call_1" }),
			expect.objectContaining({
				type: "function_call_output",
				call_id: "call_1",
			}),
		]);
	});

	it("stays usable in the last step unless there are functions", async () => {
		respond(openaiWebSearchStream, openaiResponsesStream);
		await reply({ tools: search, maxSteps: 1 });
		expect(body().tool_choice).toBe("auto");
		await reply({ tools: { ...search, echo: {} }, maxSteps: 1 });
		expect(body().tool_choice).toBe("none");
	});

	it("gives a call whose ID was used before a new one, with its result", async () => {
		respond(openaiWebSearchStream, openaiWebSearchStream);
		const first = await reply({ tools: search });
		const { content } = await reply({ tools: search }, first.messageId);
		const [call, result] = content;
		if (call?.type !== "tool-call" || result?.type !== "tool-result") {
			throw new Error("no call");
		}
		expect(call.toolCallId).toMatch(/^call_[0-9a-f]{32}$/);
		expect(result.toolCallId).toBe(call.toolCallId);
	});
});

describe("a conversation continued after a hosted tool", () => {
	it("sends the calls back to the same provider, with or without the tool", async () => {
		for (const tools of [search, { web_search: null }]) {
			respond(openaiWebSearchStream, openaiResponsesStream);
			const first = await reply({ tools: search });
			const next = await reply({ tools }, first.messageId);
			expect(next.generation?.status).toBe("complete");
			expect(body().input).toEqual([
				expect.objectContaining({ role: "user" }),
				searchItem,
				openPageItem,
				expect.objectContaining({
					role: "assistant",
					content: openaiWebSearchText,
				}),
				expect.objectContaining({ role: "user" }),
			]);
			if (tools === search) {
				expect(body().tools).toEqual([{ type: "web_search" }]);
			} else {
				expect(body()).not.toHaveProperty("tools");
				expect(body()).not.toHaveProperty("tool_choice");
			}
		}
	});

	it.each([
		{ provider: "openai", response: openaiResponsesStream },
		{ provider: "anthropic", response: anthropicTextStream },
	])(
		"sends only the text to another provider ($provider)",
		async ({ provider, response }) => {
			respond(openaiWebSearchStream, response);
			const first = await reply({ tools: search });
			const next = await reply(
				{ provider, params: { maxOutputTokens: 1024 }, tools: null },
				first.messageId,
			);
			expect(next.generation?.status).toBe("complete");
			const sent = mock.calls.at(-1)?.body ?? "";
			expect(sent).toContain("Node.js 24 is the latest LTS.");
			expect(sent).not.toContain("web_search");
			expect(sent).not.toContain("ws_1");
			expect(body()).not.toHaveProperty("tools");
			const omitted = { treatment: { type: "omitted" } };
			expect(
				getLlmCallsWithContext(db, next.id)[0]?.context.messages[1]?.parts,
			).toEqual([
				...Array.from({ length: 4 }, () => expect.objectContaining(omitted)),
				{ ref: { message: first.messageId, part: 4 } },
			]);
		},
	);

	it("goes on after a search that failed", async () => {
		respond(openaiFailedWebSearchStream, openaiResponsesStream);
		const first = await reply({ tools: search });
		expect(first.generation?.status).toBe("complete");
		expect(first.content).toEqual([
			{ ...searchCall, toolCallId: "ws_3" },
			{
				...searchResult,
				toolCallId: "ws_3",
				isError: true,
				output: { status: "failed" },
			},
		]);
		const next = await reply({ tools: search }, first.messageId);
		expect(next.generation?.status).toBe("complete");
		expect(body().input).toEqual([
			expect.objectContaining({ role: "user" }),
			expect.objectContaining({ role: "user" }),
		]);
	});

	it("leaves out a search that was interrupted", async () => {
		hand = mockLlm();
		const { id, assistantMessageId } = post({ tools: search });
		const stream = await hand.next();
		stream.text("Searching.");
		stream.emit({
			type: "tool-call",
			index: 1,
			toolCallId: "ws_1",
			toolName: "web_search",
			input: {},
			providerExecuted: true,
		});
		await settle();
		runner.abort(id);
		await runner.wait(id);
		expect(withStatus(db, getMessage(db, assistantMessageId))).toMatchObject({
			status: "aborted",
			content: [{ type: "text", text: "Searching." }, searchCall],
		});

		hand = undefined;
		respond(openaiResponsesStream);
		await reply({}, assistantMessageId);
		expect(body().input).toEqual([
			expect.objectContaining({ role: "user" }),
			expect.objectContaining({ role: "assistant", content: "Searching." }),
			expect.objectContaining({ role: "user" }),
		]);
	});
});

describe("a hosted tool the provider does not have", () => {
	it("fails with invalid_settings before calling the LLM", async () => {
		const { id, generation } = await reply({
			provider: "anthropic",
			tools: { echo: {}, web_search: {} },
		});
		expect(generation).toMatchObject({
			status: "error",
			toolOptions: null,
			error: {
				code: "invalid_settings",
				details: {
					issues: [
						{
							path: ["tools", "web_search"],
							message: expect.stringContaining("openai, chatgpt"),
						},
					],
				},
			},
		});
		expect(mock.calls).toHaveLength(0);
		expect(getLlmCalls(db, id)).toEqual([]);
	});

	it("does not keep a title from being generated", async () => {
		current.titleGeneration = { presetId: "titles" };
		conversationId = createConversation(db, { now: 2 }).id;
		respond(openaiWebSearchStream, anthropicTextStream);
		await reply({ tools: search });
		await runner.idle();
		const title = listGenerations(db, { conversationId }).items.find(
			({ purpose }) => purpose === "title",
		);
		expect(title).toMatchObject({ status: "complete" });
		expect(getConversation(db, conversationId)?.title).toBe("Hello world");
		expect(body()).not.toHaveProperty("tools");
		expect(mock.calls.at(-1)?.body).not.toContain("ws_1");
	});
});
