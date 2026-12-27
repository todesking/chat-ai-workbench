import {
	type Config,
	type ContentPart,
	type GenerationEvent,
	type JsonObject,
	JsonObjectSchema,
	type MessageAside,
	type MessageContent,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { getLlmCallTokens } from "../context/tokens.ts";
import { createConversation, getConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getGeneration } from "../db/generations.ts";
import { addMessage, getMessage } from "../db/messages.ts";
import { searchConversations } from "../db/search.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import { streamLlm } from "../llm/adapter.ts";
import { anthropicTextStream } from "../llm/anthropic-fixtures.ts";
import {
	openaiCompactionItem,
	openaiOutputStream,
	openaiSearchAction,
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
} from "./test-helpers.ts";

const contextManagement = [{ type: "compaction", compactThreshold: 10 }];

const anthropicCompact = { type: "compact_20260112" };
const anthropicClear = { type: "clear_tool_uses_20250919" };
const anthropicSettings = {
	provider: "anthropic",
	model: "claude-opus-5-6",
	providerOptions: {
		anthropic: {
			contextManagement: { edits: [anthropicCompact, anthropicClear] },
		},
	},
};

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
			settings: {
				provider: "main",
				model: "gpt-6-luna",
				system: "Be brief",
				compactThreshold: 5000,
			},
		},
		{
			id: "titles",
			name: "Titles",
			settings: {
				provider: "main",
				model: "gpt-6-luna",
				compactThreshold: 5000,
				providerOptions: {
					openai: { contextManagement, textVerbosity: "low" },
				},
			},
		},
		{
			id: "anthropic-titles",
			name: "Anthropic titles",
			settings: anthropicSettings,
		},
	],
	defaultPresetId: "preset-1",
};

const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({ text: z.string() }),
	optionsSchema: z.strictObject({}),
	execute: async ({ text }) => ({ output: { echo: text } }),
});

let db: Db;
let responses: MockResponse[];
let mock: ReturnType<typeof mockFetch>;
// Used instead of the real adapter while set.
let hand: MockLlm | undefined;
let titlePresetId: string;
let runner: GenerationRunner;
let conversations: Conversations;
let conversationId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	responses = [];
	mock = mockFetch(responses);
	hand = undefined;
	titlePresetId = "titles";
	({ runner, conversations } = runnerWithOperations({
		db,
		config: {
			getConfig: () => ({
				...structuredClone(config),
				titleGeneration: { presetId: titlePresetId },
			}),
		},
		providers: testProviders(() => config, { apiKey: async () => "key" }),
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

type Question = {
	text: string;
	parentId?: string;
	settings?: JsonObject;
	aside?: MessageAside;
};

function post({ text, parentId, settings = {}, aside }: Question) {
	const { generation } = conversations.postMessages({
		conversationId,
		parentId: parentId ?? null,
		message: {
			role: "user",
			content: [{ type: "text", text }],
			...(aside === undefined ? {} : { aside }),
		},
		generate: { patch: settings },
	});
	if (generation === undefined) throw new Error("no generation");
	return generation;
}

async function ask(question: Question) {
	const { id, assistantMessageId } = post(question);
	await runner.wait(id);
	expect(getGeneration(db, id)).toMatchObject({ status: "complete" });
	const content: MessageContent =
		getMessage(db, assistantMessageId)?.content ?? [];
	return { id, messageId: assistantMessageId, content };
}

function body(index = -1): JsonObject {
	return JsonObjectSchema.parse(JSON.parse(mock.calls.at(index)?.body ?? ""));
}

const system = { role: "developer", content: "Be brief" };
const question = (text: string) => ({
	role: "user",
	content: [{ type: "input_text", text }],
});
const answer = (text: string) =>
	expect.objectContaining({ role: "assistant", content: text });

const compactionPart = (name: string): ContentPart => ({
	type: "compaction",
	providerMetadata: {
		openai: {
			type: "compaction",
			itemId: name,
			encryptedContent: `enc-${name}`,
		},
	},
});

const plain = (text: string) => openaiOutputStream({ text });
// A compaction, the text and another compaction.
const compactedTwice = openaiOutputStream(
	{ compaction: openaiCompactionItem("cmp_1") },
	{ text: "Second answer" },
	{ compaction: openaiCompactionItem("cmp_2") },
);

// Two questions, whose second answer compacts the history before and after it.
async function compactedConversation() {
	respond(plain("First answer"), compactedTwice);
	const first = await ask({ text: "One" });
	const second = await ask({ text: "Two", parentId: first.messageId });
	return { first, second };
}

function treatments(generationId: string, call = 0) {
	return getLlmCallsWithContext(db, generationId)[call]?.context.messages.map(
		({ parts }) => parts.map(({ treatment }) => treatment?.type ?? "sent"),
	);
}

describe("a reply whose history is compacted", () => {
	it("records and sends the compactions where they came", async () => {
		respond(compactedTwice);
		const { id, assistantMessageId } = post({ text: "One" });
		const events: GenerationEvent[] = [];
		for await (const event of runner.events(id)) events.push(event);
		expect(getMessage(db, assistantMessageId)?.content).toEqual([
			compactionPart("cmp_1"),
			expect.objectContaining({ type: "text", text: "Second answer" }),
			compactionPart("cmp_2"),
		]);
		expect(events.filter(({ type }) => type === "part")).toEqual([
			expect.objectContaining({ index: 0, part: compactionPart("cmp_1") }),
			expect.objectContaining({ index: 2, part: compactionPart("cmp_2") }),
		]);
		expect(body().context_management).toEqual([
			{ type: "compaction", compact_threshold: 5000 },
		]);
		expect(await getLlmCallTokens(db, id, 0)).toMatchObject({
			output: { scaled: false, parts: [null, expect.any(Number), null] },
		});
	});

	it("goes on with the tools after a compaction before the call", async () => {
		respond(
			openaiOutputStream(
				{ compaction: openaiCompactionItem("cmp_1") },
				{ call: { callId: "call_1", name: "echo", input: { text: "hi" } } },
			),
			plain("Done"),
		);
		const { id } = await ask({
			text: "One",
			settings: { tools: { echo: {} } },
		});
		expect(body().input).toEqual([
			system,
			openaiCompactionItem("cmp_1"),
			expect.objectContaining({ type: "function_call", call_id: "call_1" }),
			expect.objectContaining({
				type: "function_call_output",
				call_id: "call_1",
			}),
		]);
		expect(body().tools).toHaveLength(1);
		expect(treatments(id, 1)).toEqual([
			["compacted"],
			["sent", "sent", "sent"],
		]);
	});

	it("keeps the calls that a compaction came after, for their results", async () => {
		respond(
			openaiOutputStream(
				{ text: "Let me see." },
				{ call: { callId: "call_1", name: "echo", input: { text: "a" } } },
				{ call: { callId: "call_2", name: "echo", input: { text: "b" } } },
				{ compaction: openaiCompactionItem("cmp_1") },
			),
			plain("Done"),
			plain("More"),
		);
		const first = await ask({
			text: "One",
			settings: { tools: { echo: {} } },
		});
		const fromCalls = [
			expect.objectContaining({ type: "function_call", call_id: "call_1" }),
			expect.objectContaining({ type: "function_call", call_id: "call_2" }),
			openaiCompactionItem("cmp_1"),
			expect.objectContaining({
				type: "function_call_output",
				call_id: "call_1",
			}),
			expect.objectContaining({
				type: "function_call_output",
				call_id: "call_2",
			}),
		];
		expect(body().input).toEqual([system, ...fromCalls]);
		await ask({ text: "Two", parentId: first.messageId });
		expect(body().input).toEqual([
			system,
			...fromCalls,
			answer("Done"),
			question("Two"),
		]);
	});

	it("leaves out the searches before it and sends those after it", async () => {
		respond(
			openaiOutputStream(
				{ search: "ws_1" },
				{ compaction: openaiCompactionItem("cmp_1") },
				{ search: "ws_2" },
				{ text: "Found" },
			),
			plain("More"),
		);
		const first = await ask({
			text: "One",
			settings: { tools: { web_search: {} } },
		});
		await ask({ text: "Two", parentId: first.messageId });
		expect(body().input).toEqual([
			system,
			openaiCompactionItem("cmp_1"),
			{
				type: "web_search_call",
				id: "ws_2",
				status: "completed",
				action: openaiSearchAction,
			},
			answer("Found"),
			question("Two"),
		]);
	});
});

describe("a conversation continued after a compaction", () => {
	it("sends the last compaction and what follows it", async () => {
		const { second } = await compactedConversation();
		// The second answer was given the whole history.
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Two"),
		]);
		respond(plain("Third answer"), plain("Fourth answer"));
		const third = await ask({ text: "Three", parentId: second.messageId });
		const sent = [system, openaiCompactionItem("cmp_2"), question("Three")];
		expect(body().input).toEqual(sent);
		expect(treatments(third.id)).toEqual([
			["compacted"],
			["compacted"],
			["compacted"],
			["compacted", "compacted", "sent"],
			["sent"],
		]);
		expect(await getLlmCallTokens(db, third.id, 0)).toMatchObject({
			input: {
				scaled: false,
				messages: [
					{ parts: [null] },
					{ parts: [null] },
					{ parts: [null] },
					{ parts: [null, null, null] },
					{ parts: [{ cachedTokens: 0 }] },
				],
			},
		});

		// Also once the threshold is taken away.
		await ask({
			text: "Four",
			parentId: third.messageId,
			settings: { compactThreshold: null },
		});
		expect(body()).not.toHaveProperty("context_management");
		expect(body().input).toEqual([
			...sent,
			answer("Third answer"),
			question("Four"),
		]);
	});

	it("sends the whole history to a provider with another ID", async () => {
		const { second } = await compactedConversation();
		respond(plain("Third answer"), anthropicTextStream);
		const third = await ask({
			text: "Three",
			parentId: second.messageId,
			settings: { provider: "openai" },
		});
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Two"),
			answer("Second answer"),
			question("Three"),
		]);
		expect(treatments(third.id)).toEqual([
			["sent"],
			["sent"],
			["sent"],
			["omitted", "sent", "omitted"],
			["sent"],
		]);

		await ask({
			text: "Three",
			parentId: second.messageId,
			settings: { provider: "anthropic", params: { maxOutputTokens: 1024 } },
		});
		const sent = mock.calls.at(-1)?.body ?? "";
		for (const text of ["One", "First answer", "Two", "Second answer"]) {
			expect(sent).toContain(`"${text}"`);
		}
		expect(sent).not.toContain("cmp_");
		expect(sent).not.toContain("compact");
	});

	it("sends the whole history of a branch from before it", async () => {
		const { first } = await compactedConversation();
		respond(plain("Other answer"));
		const { id } = await ask({ text: "Other", parentId: first.messageId });
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Other"),
		]);
		expect(treatments(id)).toEqual([["sent"], ["sent"], ["sent"]]);
	});

	it("follows the path of an aside, and leaves the asides out of the thread", async () => {
		const { first, second } = await compactedConversation();
		respond(plain("A1"), plain("A2"), compactedTwice, plain("Main"));
		const aside = { quote: "answer" };
		await ask({ text: "Why?", parentId: first.messageId, aside });
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Why?"),
		]);
		const inAside = { text: "How?", parentId: second.messageId, aside };
		await ask(inAside);
		const expected = [system, openaiCompactionItem("cmp_2"), question("How?")];
		expect(body().input).toEqual(expected);
		// A compaction in an aside stands for nothing outside it.
		await ask({ ...inAside, parentId: first.messageId });
		await ask({ text: "Main", parentId: first.messageId });
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Main"),
		]);
	});

	it("goes on from a reply that was interrupted after it", async () => {
		respond(plain("First answer"));
		const first = await ask({ text: "One" });
		hand = mockLlm();
		const { id, assistantMessageId } = post({
			text: "Two",
			parentId: first.messageId,
		});
		const stream = await hand.next();
		stream.emit({
			type: "compaction",
			index: 0,
			providerMetadata: {
				openai: { itemId: "cmp_1", encryptedContent: "enc-cmp_1" },
			},
		});
		await settle();
		runner.abort(id);
		await runner.wait(id);
		expect(getGeneration(db, id)?.status).toBe("aborted");

		hand = undefined;
		respond(plain("Again"), plain("Third"));
		await ask({ text: "Three", parentId: assistantMessageId });
		expect(body().input).toEqual([
			system,
			openaiCompactionItem("cmp_1"),
			question("Three"),
		]);
		// Asked again instead, the interrupted reply is not part of the history.
		await ask({ text: "Two", parentId: first.messageId });
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Two"),
		]);
	});

	it("does not use the compactions of a message no generation wrote", async () => {
		respond(plain("First answer"), plain("More"));
		const first = await ask({ text: "One" });
		const copy = addMessage(db, {
			conversationId,
			parentId: first.messageId,
			role: "user",
			content: [{ type: "text", text: "Two" }],
			now: 5,
		});
		const added = addMessage(db, {
			conversationId,
			parentId: copy.id,
			role: "assistant",
			content: [compactionPart("cmp_1"), { type: "text", text: "Copied" }],
			now: 6,
		});
		await ask({ text: "Three", parentId: added.id });
		expect(body().input).toEqual([
			system,
			question("One"),
			answer("First answer"),
			question("Two"),
			answer("Copied"),
			question("Three"),
		]);
	});

	it("is found by the text on both sides of the compactions", async () => {
		const { second } = await compactedConversation();
		for (const query of ["First answer", "Second answer"]) {
			expect(searchConversations(db, { query }).items).toHaveLength(1);
		}
		expect(searchConversations(db, { query: "enc-cmp" }).items).toEqual([]);
		expect(second.content).toHaveLength(3);
	});
});

describe("a title", () => {
	it("is made from the whole history, without asking for a compaction", async () => {
		conversationId = createConversation(db, { now: 2 }).id;
		respond(compactedTwice, plain("The title"));
		await ask({ text: "One" });
		await runner.idle();
		expect(getConversation(db, conversationId)?.title).toBe("The title");
		expect(mock.calls).toHaveLength(2);
		expect(body(0)).toHaveProperty("context_management");
		expect(body()).not.toHaveProperty("context_management");
		expect(body().text).toMatchObject({ verbosity: "low" });
		expect(body().input).toEqual([
			expect.objectContaining({ role: "developer" }),
			question("One"),
			answer("Second answer"),
			expect.objectContaining({ role: "user" }),
		]);
	});

	it("is made without the compaction of an Anthropic preset", async () => {
		titlePresetId = "anthropic-titles";
		conversationId = createConversation(db, { now: 2 }).id;
		respond(anthropicTextStream, anthropicTextStream);
		await ask({ text: "One", settings: anthropicSettings });
		await runner.idle();
		expect(getConversation(db, conversationId)?.title).toBe("Hello world");
		expect(mock.calls).toHaveLength(2);
		expect(body(0).context_management).toEqual({
			edits: [anthropicCompact, anthropicClear],
		});
		expect(body().context_management).toEqual({ edits: [anthropicClear] });
		expect(mock.calls.at(-1)?.body).not.toContain("compact_20260112");
	});
});
