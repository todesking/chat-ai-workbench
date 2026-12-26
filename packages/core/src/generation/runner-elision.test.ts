import type {
	Config,
	ContentPart,
	GenerationEvent,
	JsonObject,
	MessageContent,
} from "@caw/shared";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import * as z from "zod";
import { ELIDED_TOOL_RESULT } from "../context/elide.ts";
import { renderModelContext } from "../context/render.ts";
import { storedContextReader } from "../context/resolve.ts";
import { loadTokenCounter } from "../context/token-counter.ts";
import { createConversation, getConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	getGeneration,
	getMessageGenerations,
	listGenerations,
} from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import { createToolRegistry } from "../tools/registry.ts";
import { defineTool, type ToolResult } from "../tools/types.ts";
import { PREFETCH_FAILED_ERROR_CODE } from "./errors.ts";
import type { GenerationRunner } from "./runner.ts";
import {
	type MockLlm,
	type MockLlmStream,
	mockLlm,
	testProviders,
} from "./test-helpers.ts";

vi.mock("../context/token-counter.ts", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("../context/token-counter.ts")>();
	return {
		...original,
		loadTokenCounter: vi.fn(original.loadTokenCounter),
	};
});

// Every page takes a little more than 1000 tokens, so 4 exceed the threshold,
// and 3 of them are elided to get below half of it.
const THRESHOLD = 4000;
const PAGE = "word ".repeat(1000);

const config: Config = {
	providers: { mock: { type: "openai" } },
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: {
				provider: "mock",
				model: "model-1",
				tools: { web_fetch: {} },
				maxSteps: 20,
				elideToolResultsThreshold: THRESHOLD,
			},
		},
		{
			id: "titles",
			name: "Titles",
			settings: {
				provider: "mock",
				model: "small",
				elideToolResultsThreshold: 1,
			},
		},
	],
	defaultPresetId: "preset-1",
	titleGeneration: { presetId: "titles" },
};

// Its results have the page as their body, but for "https://fail.example/".
const webFetchTool = defineTool({
	name: "web_fetch",
	description: "Fetches a page.",
	inputSchema: z.strictObject({ url: z.string() }),
	optionsSchema: z.strictObject({}),
	async execute({ url }, _options, ctx): Promise<ToolResult> {
		if (url === "https://fail.example/") {
			return { output: { error: "http_error" }, isError: true };
		}
		const data = new TextEncoder().encode(`${url} ${PAGE}`);
		const blobHash = await ctx.saveBlob(data, "text/plain");
		return { output: { url }, body: { blobHash, mediaType: "text/plain" } };
	},
});

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let conversationId: string;

beforeAll(async () => {
	await loadTokenCounter();
});

beforeEach(() => {
	vi.mocked(loadTokenCounter).mockClear();
	db = openMemoryDatabase();
	llm = mockLlm();
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		tools: createToolRegistry([webFetchTool]),
		logger: { warn: () => {} },
	}));
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

type Reply = { id: string; messageId: string; streams: MockLlmStream[] };

function post(text: string, parentId: string | null, patch: JsonObject) {
	const { generation } = conversations.postMessages({
		conversationId,
		parentId,
		message: { role: "user", content: [{ type: "text", text }] },
		generate: { patch },
	});
	if (generation === undefined) throw new Error("no generation");
	return generation;
}

let nextPage = 0;

// Answers a generation with one call of web_fetch in each of `pages` LLM calls,
// then a text.
async function answer(id: string, pages: number): Promise<MockLlmStream[]> {
	const streams: MockLlmStream[] = [];
	for (let i = 0; i < pages; i++) {
		const stream = await llm.next();
		streams.push(stream);
		const page = nextPage++;
		stream.toolCall(`call_${page}`, "web_fetch", {
			url: `https://site.example/${page}`,
		});
		stream.finish("tool-calls");
	}
	const last = await llm.next();
	streams.push(last);
	last.text("Done");
	last.finish();
	await runner.wait(id);
	expect(getGeneration(db, id)).toMatchObject({ status: "complete" });
	return streams;
}

async function ask(
	pages: number,
	{
		parentId = null,
		patch = {},
		text = "Read",
	}: { parentId?: string | null; patch?: JsonObject; text?: string } = {},
): Promise<Reply> {
	const { id, assistantMessageId } = post(text, parentId, patch);
	const streams = await answer(id, pages);
	return { id, messageId: assistantMessageId, streams };
}

// The tool results of a request, by whether they were sent whole.
function sentResults(stream: MockLlmStream | undefined): boolean[] {
	return (stream?.request.messages ?? []).flatMap(({ content }) =>
		content.flatMap((part: ContentPart) =>
			part.type === "tool-result" ? part.output !== ELIDED_TOOL_RESULT : [],
		),
	);
}

// The number of elided results of each request, which are always the first
// ones.
function elidedCounts({ streams }: Reply): number[] {
	return streams.map((stream) => {
		const sent = sentResults(stream);
		const elided = sent.filter((whole) => !whole).length;
		expect(sent).toEqual(sent.map((_, index) => index >= elided));
		return elided;
	});
}

describe("a reply whose context exceeds the threshold", () => {
	it("goes on without its oldest tool results, as recorded", async () => {
		const { id, assistantMessageId } = post("Read", null, {});
		const collected: GenerationEvent[] = [];
		const collecting = (async () => {
			for await (const event of runner.events(id)) collected.push(event);
		})();
		const streams = await answer(id, 8);
		await collecting;
		const reply = { id, messageId: assistantMessageId, streams };
		const counts = [0, 0, 0, 0, 3, 3, 3, 6, 6];
		expect(elidedCounts(reply)).toEqual(counts);

		const generation = getGeneration(db, id);
		if (generation === undefined) throw new Error("no generation");
		const calls = getLlmCallsWithContext(db, id);
		expect(calls.map((call) => call.elidedToolResults)).toEqual(counts);
		calls.forEach(({ context }, index) => {
			const reader = storedContextReader(db, generation, context);
			expect(renderModelContext(context, reader).messages).toEqual(
				streams[index]?.request.messages,
			);
		});
		expect(
			collected.flatMap((event) =>
				event.type === "llm-call-start" ? event.elidedToolResults : [],
			),
		).toEqual(counts);
		expect(getMessageGenerations(db, [id])).toMatchObject([
			{ elidedToolResults: 6 },
		]);
		expect(collected.at(-1)).not.toHaveProperty("elidedToolResults");
		// The calls stay, and the results are kept.
		const sent = streams.at(-1)?.request.messages.at(-1)?.content ?? [];
		expect(sent.slice(0, 2)).toEqual([
			expect.objectContaining({ type: "tool-call", toolName: "web_fetch" }),
			{
				type: "tool-result",
				toolCallId: expect.any(String),
				toolName: "web_fetch",
				isError: false,
				output: ELIDED_TOOL_RESULT,
			},
		]);
		const content: MessageContent =
			getMessage(db, assistantMessageId)?.content ?? [];
		expect(content[1]).toMatchObject({
			type: "tool-result",
			output: { url: expect.any(String) },
			body: { mediaType: "text/plain" },
		});
	});

	it("keeps the results of the URL prefetch for the first call", async () => {
		const urls = [1, 2, 3, 4, 5].map((n) => `https://site.example/p${n}`);
		const reply = await ask(1, {
			text: urls.join(" "),
			patch: { prefetchUrls: { onError: "fail", maxUrls: 5 } },
		});
		expect(sentResults(reply.streams[0])).toHaveLength(5);
		expect(elidedCounts(reply)).toEqual([0, 5]);
	});

	it("leaves what is compacted as it is", async () => {
		const { id } = post("Read", null, { compactThreshold: 100_000 });
		const first = await llm.next();
		first.toolCall("early", "web_fetch", { url: "https://a.example/" });
		first.finish("tool-calls");
		const second = await llm.next();
		second.emit({
			type: "compaction",
			index: 0,
			providerMetadata: { openai: { itemId: "cmp_1", encryptedContent: "e" } },
		});
		second.emit({
			type: "tool-call",
			index: 1,
			toolCallId: "late",
			toolName: "web_fetch",
			input: { url: "https://b.example/" },
		});
		second.finish("tool-calls");
		await answer(id, 4);
		const last = getLlmCallsWithContext(db, id).at(-1);
		expect(
			last?.context.messages.map(({ parts }) =>
				parts.map(({ treatment }) => treatment?.type ?? "sent"),
			),
		).toEqual([
			["compacted"],
			[
				...["compacted", "compacted", "sent"],
				...["sent", "elided"],
				...["sent", "elided"],
				...["sent", "elided"],
				...["sent", "sent"],
				...["sent", "sent"],
			],
		]);
		expect(last?.elidedToolResults).toBe(3);
	});
});

describe("the replies after one with elided results", () => {
	it("go on without them, until the threshold is exceeded again", async () => {
		const first = await ask(5);
		expect(elidedCounts(first)).toEqual([0, 0, 0, 0, 3, 3]);
		const second = await ask(1, { parentId: first.messageId });
		expect(elidedCounts(second)).toEqual([3, 3]);
		const third = await ask(1, { parentId: second.messageId });
		expect(elidedCounts(third)).toEqual([3, 6]);
	});

	it("go on without them in an aside too", async () => {
		const first = await ask(4);
		const { generation } = conversations.postMessages({
			conversationId,
			parentId: first.messageId,
			message: {
				role: "user",
				content: [{ type: "text", text: "Why?" }],
				aside: { quote: "Done" },
			},
			generate: {},
		});
		const streams = await answer(generation?.id ?? "", 0);
		expect(sentResults(streams[0])).toEqual([false, false, false, true]);
	});

	it("give the results back on a branch from before they were elided", async () => {
		const first = await ask(2);
		const second = await ask(2, { parentId: first.messageId });
		expect(elidedCounts(second)).toEqual([0, 0, 3]);
		const branch = await ask(0, { parentId: first.messageId });
		expect(elidedCounts(branch)).toEqual([0]);
	});

	it("start from the state before the reply when it is generated again", async () => {
		const first = await ask(4);
		const second = await ask(3, { parentId: first.messageId });
		expect(elidedCounts(second)).toEqual([3, 3, 3, 6]);
		const parentId = getMessage(db, second.messageId)?.parentId ?? null;
		const { generation } = conversations.postMessages({
			conversationId,
			parentId,
			generate: {},
		});
		const streams = await answer(generation?.id ?? "", 0);
		expect(sentResults(streams[0])).toEqual([false, false, false, true]);
	});

	it("are given everything without the setting", async () => {
		const first = await ask(4);
		const second = await ask(0, {
			parentId: first.messageId,
			patch: { elideToolResultsThreshold: null },
		});
		expect(elidedCounts(second)).toEqual([0]);
		// Nor is it elided again before the threshold is exceeded.
		const third = await ask(0, {
			parentId: second.messageId,
			patch: { elideToolResultsThreshold: 100_000 },
		});
		expect(elidedCounts(third)).toEqual([0]);
	});

	it("go on without them after a reply that failed before its first LLM call", async () => {
		const first = await ask(4);
		const failed = post("Read https://fail.example/", first.messageId, {
			prefetchUrls: { onError: "fail" },
		});
		await runner.wait(failed.id);
		expect(getGeneration(db, failed.id)?.error?.code).toBe(
			PREFETCH_FAILED_ERROR_CODE,
		);
		expect(getLlmCallsWithContext(db, failed.id)).toEqual([]);
		const next = await ask(0, {
			parentId: failed.assistantMessageId,
			patch: { prefetchUrls: null },
		});
		expect(sentResults(next.streams[0]).slice(0, 4)).toEqual([
			false,
			false,
			false,
			true,
		]);
	});
});

describe("nothing is elided", () => {
	it("without the setting, nor is the tokenizer loaded", async () => {
		const reply = await ask(6, { patch: { elideToolResultsThreshold: null } });
		expect(elidedCounts(reply)).toEqual([0, 0, 0, 0, 0, 0, 0]);
		expect(loadTokenCounter).not.toHaveBeenCalled();
	});

	it("for a title, whatever its settings", async () => {
		conversationId = createConversation(db, { now: 2 }).id;
		await ask(2, { patch: { elideToolResultsThreshold: null } });
		const title = await llm.next();
		title.text("The title");
		title.finish();
		await runner.idle();
		expect(getConversation(db, conversationId)?.title).toBe("The title");
		const [generation] = listGenerations(db, {
			conversationId,
			purpose: "title",
		}).items;
		expect(generation).toMatchObject({ elidedToolResults: 0 });
		expect(sentResults(title)).toEqual([]);
		expect(loadTokenCounter).not.toHaveBeenCalled();
	});
});
