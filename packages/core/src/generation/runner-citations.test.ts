import {
	type Config,
	citeMarker,
	type GenerationEvent,
	type JsonObject,
	type MessageContent,
	type SourcePart,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { CITATION_INSTRUCTIONS } from "../context/citation-instructions.ts";
import { ELIDED_TOOL_RESULT } from "../context/elide.ts";
import { createConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getGeneration, listGenerations } from "../db/generations.ts";
import { addMessage, getMessage } from "../db/messages.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import { createToolRegistry } from "../tools/registry.ts";
import { defineTool } from "../tools/types.ts";
import type { GenerationRunner } from "./runner.ts";
import {
	type MockLlm,
	mockLlm,
	settle,
	testProviders,
} from "./test-helpers.ts";

const config: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
	},
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: { provider: "mock", model: "model-1", system: "Be brief." },
		},
		{
			id: "titles",
			name: "Titles",
			settings: { provider: "mock", model: "small", system: "Name it." },
		},
	],
	defaultPresetId: "preset-1",
	titleGeneration: { presetId: "titles" },
};

const searchTool = defineTool({
	name: "search",
	description: "Gives two sources.",
	inputSchema: z.strictObject({}),
	optionsSchema: z.strictObject({}),
	givesSources: true,
	async execute(_input, _options, ctx) {
		return {
			output: {},
			sources: [0, 1].map((index) => ({
				sourceId: ctx.sourceId("search", index),
				url: `https://example.com/${index}`,
				title: `Source ${index}`,
			})),
		};
	},
});

function searchSource(sourceId: string, index: number): SourcePart {
	return {
		type: "source",
		sourceId,
		url: `https://example.com/${index}`,
		title: `Source ${index}`,
	};
}

const SEARCH: JsonObject = { tools: { search: {} } };
const WITH_CITATIONS = `Be brief.\n\n${CITATION_INSTRUCTIONS}`;

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let conversationId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	llm = mockLlm();
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		tools: createToolRegistry([searchTool]),
		logger: { warn: () => {} },
	}));
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

function post(
	patch: JsonObject = {},
	parentId: string | null = null,
	conversation = conversationId,
) {
	const { generation } = conversations.postMessages({
		conversationId: conversation,
		parentId,
		message: { role: "user", content: [{ type: "text", text: "Q" }] },
		generate: { patch },
	});
	if (generation === undefined) throw new Error("no generation");
	return generation;
}

// Adds a question and a reply that no generation wrote.
function addReply(content: MessageContent): string {
	const { id: parentId } = addMessage(db, {
		conversationId,
		parentId: null,
		role: "user",
		content: [{ type: "text", text: "Q" }],
	});
	return addMessage(db, {
		conversationId,
		parentId,
		role: "assistant",
		content,
	}).id;
}

function collect(generationId: string) {
	const events: GenerationEvent[] = [];
	const done = (async () => {
		for await (const event of runner.events(generationId)) events.push(event);
		return events;
	})();
	return { events, done };
}

async function search() {
	const stream = await llm.next();
	stream.toolCall("call_1", "search", {});
	stream.finish("tool-calls");
	return stream;
}

// The parts of the reply but for the tool calls and their results.
function written(messageId: string): MessageContent {
	return (getMessage(db, messageId)?.content ?? []).filter(
		({ type }) => type !== "tool-call" && type !== "tool-result",
	);
}

describe("the sources a reply cites", () => {
	it("are recorded once, before the text that closes their first marker", async () => {
		const { id, assistantMessageId } = post(SEARCH);
		const { done } = collect(id);
		await search();
		const marker = citeMarker(["turn0search1"]);
		const deltas = [
			"A claim.",
			marker.slice(0, 1),
			marker.slice(1, 9),
			`${marker.slice(9)} Another.`,
			marker,
			" End.",
		];
		const answer = await llm.next();
		answer.text(...deltas);
		answer.text(`Again.${citeMarker(["turn0search1", "turn0search0"])}`);
		answer.finish();
		await runner.wait(id);

		expect(written(assistantMessageId)).toEqual([
			{ type: "text", text: deltas.join("") },
			searchSource("turn0search1", 1),
			{
				type: "text",
				text: `Again.${citeMarker(["turn0search1", "turn0search0"])}`,
			},
			searchSource("turn0search0", 0),
		]);
		const events = await done;
		const start = events.findIndex(({ type }) => type === "part-start");
		expect(
			events.slice(start, -2).map(({ seq: _, ...event }) => event),
		).toEqual([
			{ type: "part-start", index: 2, partType: "text" },
			...deltas.slice(0, 3).map((text) => ({ type: "delta", index: 2, text })),
			{ type: "part", index: 3, part: searchSource("turn0search1", 1) },
			...deltas.slice(3).map((text) => ({ type: "delta", index: 2, text })),
			{ type: "part-end", index: 2 },
			{ type: "part-start", index: 4, partType: "text" },
			{ type: "part", index: 5, part: searchSource("turn0search0", 0) },
			expect.objectContaining({ type: "delta", index: 4 }),
			{ type: "part-end", index: 4 },
		]);
	});

	it("may come from the tool results of an earlier reply", async () => {
		const first = post(SEARCH);
		await search();
		(await llm.next()).finish();
		await runner.wait(first.id);

		const { id, assistantMessageId } = post({}, first.assistantMessageId);
		const stream = await llm.next();
		stream.text(`As found.${citeMarker(["turn0search0"])}`);
		stream.finish();
		await runner.wait(id);
		expect(written(assistantMessageId)).toEqual([
			{ type: "text", text: `As found.${citeMarker(["turn0search0"])}` },
			searchSource("turn0search0", 0),
		]);
	});

	it("may come from the sources of an imported reply", async () => {
		const source: SourcePart = {
			type: "source",
			sourceId: "turn5news2",
			title: "Imported",
			attribution: "News",
			publishedAt: 5,
		};
		const marker = citeMarker(["turn5news2"]);
		const parentId = addReply([
			{ type: "text", text: `A claim.${marker}` },
			source,
		]);
		const { id, assistantMessageId } = post({}, parentId);
		const stream = await llm.next();
		stream.text(`Still so.${marker}`);
		stream.finish();
		await runner.wait(id);
		expect(written(assistantMessageId)).toEqual([
			{ type: "text", text: `Still so.${marker}` },
			source,
		]);
	});

	it("may come from a tool result left out to save context", async () => {
		const call = { toolCallId: "old", toolName: "search" };
		const { type: _, ...source } = searchSource("turn0search0", 0);
		const parentId = addReply([
			{ type: "tool-call", ...call, input: {} },
			{
				type: "tool-result",
				...call,
				isError: false,
				output: { text: "word ".repeat(500) },
				sources: [source],
			},
			{ type: "text", text: "Found." },
		]);
		const { id, assistantMessageId } = post(
			{ elideToolResultsThreshold: 1 },
			parentId,
		);
		const stream = await llm.next();
		expect(stream.request.messages[1]?.content[1]).toMatchObject({
			output: ELIDED_TOOL_RESULT,
		});
		stream.text(`As found.${citeMarker(["turn0search0"])}`);
		stream.finish();
		await runner.wait(id);
		expect(written(assistantMessageId)).toContainEqual(
			searchSource("turn0search0", 0),
		);
	});

	it("are not recorded for an unknown ID, and the reply goes on", async () => {
		const { id, assistantMessageId } = post(SEARCH);
		await search();
		const text = `A claim.${citeMarker(["turn9search9"])}`;
		const stream = await llm.next();
		stream.text(text, " More.");
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.status).toBe("complete");
		expect(written(assistantMessageId)).toEqual([
			{ type: "text", text: `${text} More.` },
		]);
	});

	it("are not recorded from its reasoning", async () => {
		const { id, assistantMessageId } = post(SEARCH);
		await search();
		const text = `Think.${citeMarker(["turn0search0"])}`;
		const stream = await llm.next();
		stream.emit(
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text },
			{ type: "part-end", index: 0 },
		);
		stream.finish();
		await runner.wait(id);
		expect(written(assistantMessageId)).toEqual([{ type: "reasoning", text }]);
	});

	it("stay in an aborted reply", async () => {
		const { id, assistantMessageId } = post(SEARCH);
		const { events, done } = collect(id);
		await search();
		const text = `A claim.${citeMarker(["turn0search0"])}`;
		const stream = await llm.next();
		stream.emit(
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text },
			{ type: "delta", index: 0, text: " \ue200cite\ue202turn0sea" },
		);
		await settle();
		expect(events.at(-1)).toMatchObject({ type: "delta" });
		expect(runner.abort(id)).toBe(true);
		await runner.wait(id);

		expect(getGeneration(db, id)?.status).toBe("aborted");
		const parts = [
			{ type: "text", text: `${text} \ue200cite\ue202turn0sea` },
			searchSource("turn0search0", 0),
		];
		expect(written(assistantMessageId)).toEqual(parts);
		const last = (await done).at(-1);
		expect(last).toMatchObject({ type: "aborted" });
		expect(last).toHaveProperty(
			"content",
			getMessage(db, assistantMessageId)?.content,
		);
	});
});

describe("the citation instructions", () => {
	it("are given in every step with a tool that gives sources, and not to the title", async () => {
		const untitled = createConversation(db, { title: null, now: 1 }).id;
		const { id } = post({ ...SEARCH, maxSteps: 2 }, null, untitled);
		const first = await search();
		const second = await llm.next();
		expect(first.request.settings.system).toBe(WITH_CITATIONS);
		expect(second.request.settings.system).toBe(WITH_CITATIONS);
		second.text(`A claim.${citeMarker(["turn0search0"])}`);
		second.finish();
		await runner.wait(id);

		const title = await llm.next();
		expect(title.request.settings.system).toBe("Name it.");
		title.text(`Title${citeMarker(["turn0search0"])}`);
		title.finish();
		await runner.idle();
		const [titled] = listGenerations(db, {
			conversationId: untitled,
			purpose: "title",
		}).items;
		expect(titled?.output?.map(({ type }) => type)).toEqual(["text"]);
	});

	it("are given without tools while a tool result sent has sources", async () => {
		const plain = post();
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe("Be brief.");
		stream.finish();
		await runner.wait(plain.id);

		const first = post(SEARCH);
		await search();
		(await llm.next()).finish();
		await runner.wait(first.id);
		const { id } = post({ tools: null }, first.assistantMessageId);
		const next = await llm.next();
		expect(next.request.settings.system).toBe(WITH_CITATIONS);
		next.finish();
		await runner.wait(id);
	});
});
