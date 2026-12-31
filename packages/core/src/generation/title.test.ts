import { type Config, citeMarker } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TITLE_REQUEST } from "../context/title-request.ts";
import {
	createConversation,
	getConversation,
	softDeleteConversation,
	updateConversation,
} from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getGeneration } from "../db/generations.ts";
import { addMessage, listMessages } from "../db/messages.ts";
import { type Generation, generations } from "../db/schema.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import type { GenerationRunner } from "./runner.ts";
import {
	type MockLlm,
	type MockLlmStream,
	mockLlm,
	testProviders,
} from "./test-helpers.ts";
import {
	normalizeTitle,
	TITLE_MAX_LENGTH,
	TITLE_MAX_OUTPUT_TOKENS,
	TITLE_SYSTEM_PROMPT,
	titleGenerationSettings,
} from "./title.ts";

const baseConfig: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
		small: { type: "anthropic" },
	},
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: {
				provider: "mock",
				model: "model-1",
				system: "Be brief",
				params: { temperature: 0.7, maxOutputTokens: 4000 },
				providerOptions: { openaiCompatible: { reasoningEffort: "high" } },
				extraBody: { custom: true },
			},
		},
		{
			id: "title-preset",
			name: "Titles",
			settings: { provider: "small", model: "haiku" },
		},
	],
	defaultPresetId: "preset-1",
};

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let conversationId: string;

function createRunner(config: Config) {
	return runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		logger: { warn: () => {} },
	});
}

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function titleGenerations(): Generation[] {
	return db
		.select()
		.from(generations)
		.all()
		.filter((g) => g.purpose === "title");
}

// Sends a message and completes the reply; returns the reply's IDs.
async function reply(answer = "Answer") {
	const result = conversations.postMessages({
		conversationId,
		parentId: null,
		message: { role: "user", content: text("Question") },
		generate: {},
	});
	const stream = await llm.next();
	stream.text(answer);
	stream.finish();
	await runner.wait(result.generation?.id ?? "");
	return {
		userId: result.messages[0]?.id ?? "",
		assistantId: result.generation?.assistantMessageId ?? "",
	};
}

async function answerTitle(stream: MockLlmStream, title: string) {
	stream.text(title);
	stream.finish();
	await runner.idle();
}

beforeEach(() => {
	db = openMemoryDatabase();
	llm = mockLlm();
	({ runner, conversations } = createRunner(baseConfig));
	conversationId = createConversation(db, { now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

describe("title generation", () => {
	it("titles an untitled conversation after a successful reply", async () => {
		const { userId, assistantId } = await reply();
		const messageCount = listMessages(db, conversationId).length;
		const stream = await llm.next();
		expect(stream.request.settings).toEqual({
			provider: "mock",
			model: "model-1",
			system: TITLE_SYSTEM_PROMPT,
			params: { temperature: 0.7, maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS },
		});
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Question") },
			{ role: "assistant", content: text("Answer") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);

		await answerTitle(stream, '"Cats and dogs"\n');

		expect(getConversation(db, conversationId)?.title).toBe("Cats and dogs");
		expect(listMessages(db, conversationId)).toHaveLength(messageCount);
		const [generation] = titleGenerations();
		expect(generation).toMatchObject({
			purpose: "title",
			status: "complete",
			provider: "mock",
			model: "model-1",
			presetId: null,
			providerSnapshot: { type: "openai-compatible" },
			inputMessageIds: [userId, assistantId],
			// Stored as generated, before normalization.
			output: text('"Cats and dogs"\n'),
		});
		const events = [];
		for await (const event of runner.events(generation?.id ?? "")) {
			events.push(event);
		}
		expect(events[0]).toMatchObject({
			type: "started",
			purpose: "title",
			messageId: null,
		});
		expect(events.at(-1)).toMatchObject({ type: "finished", content: null });
	});

	it("leaves earlier reasoning out of the title request", async () => {
		const result = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Question") },
			generate: {},
		});
		const replyStream = await llm.next();
		replyStream.emit(
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text: "thinking" },
			{ type: "part-end", index: 0 },
			{ type: "part-start", index: 1, partType: "text" },
			{ type: "delta", index: 1, text: "Answer" },
			{ type: "part-end", index: 1 },
		);
		replyStream.finish();
		await runner.wait(result.generation?.id ?? "");

		const stream = await llm.next();
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Question") },
			{ role: "assistant", content: text("Answer") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
	});

	it("drops a reply that holds only reasoning from the title request", async () => {
		const result = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Question") },
			generate: {},
		});
		const replyStream = await llm.next();
		replyStream.emit(
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text: "thinking" },
			{ type: "part-end", index: 0 },
		);
		replyStream.finish();
		await runner.wait(result.generation?.id ?? "");

		const stream = await llm.next();
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Question") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
	});

	it("leaves tool parts out of the title request", async () => {
		const question = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Summarize https://example.com"),
		});
		const toolOnly = addMessage(db, {
			conversationId,
			parentId: question.id,
			role: "assistant",
			content: [
				{
					type: "tool-call",
					toolCallId: "call_1",
					toolName: "web_fetch",
					input: { url: "https://example.com" },
				},
				{
					type: "tool-result",
					toolCallId: "call_1",
					toolName: "web_fetch",
					isError: false,
					output: { title: "Example" },
				},
			],
		});
		const result = conversations.postMessages({
			conversationId,
			parentId: toolOnly.id,
			message: { role: "user", content: text("Again") },
			generate: {},
		});
		const replyStream = await llm.next();
		replyStream.text("Answer");
		replyStream.finish();
		await runner.wait(result.generation?.id ?? "");

		const stream = await llm.next();
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Summarize https://example.com") },
			{ role: "user", content: text("Again") },
			{ role: "assistant", content: text("Answer") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
	});

	it("does not start when the conversation already has a title", async () => {
		updateConversation(db, conversationId, { title: "Named" });
		await reply();
		await runner.idle();
		expect(llm.streams).toHaveLength(1);
		expect(titleGenerations()).toHaveLength(0);
		expect(getConversation(db, conversationId)?.title).toBe("Named");
	});

	it("does not start after a reply inside an aside", async () => {
		const user = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Question"),
		});
		const answer = addMessage(db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: text("Answer"),
		});
		const aside = conversations.postMessages({
			conversationId,
			parentId: answer.id,
			message: {
				role: "user",
				content: text("> Answer\n\nMore?"),
				aside: { quote: "Answer" },
			},
			generate: {},
		});
		const asideStream = await llm.next();
		asideStream.text("Detail");
		asideStream.finish();
		await runner.wait(aside.generation?.id ?? "");
		const followUp = conversations.postMessages({
			conversationId,
			parentId: aside.generation?.assistantMessageId ?? "",
			message: { role: "user", content: text("And?") },
			generate: {},
		});
		const followUpStream = await llm.next();
		followUpStream.text("More");
		followUpStream.finish();
		await runner.wait(followUp.generation?.id ?? "");
		await runner.idle();
		expect(llm.streams).toHaveLength(2);
		expect(titleGenerations()).toHaveLength(0);
		expect(getConversation(db, conversationId)?.title).toBeNull();

		const main = conversations.postMessages({
			conversationId,
			parentId: answer.id,
			message: { role: "user", content: text("Next") },
			generate: {},
		});
		const mainStream = await llm.next();
		mainStream.text("Reply");
		mainStream.finish();
		await runner.wait(main.generation?.id ?? "");
		expect(titleGenerations()).toHaveLength(1);
		await answerTitle(await llm.next(), "Main title");
		expect(getConversation(db, conversationId)?.title).toBe("Main title");
	});

	it("does not start after a failed or aborted reply", async () => {
		const failed = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const stream = await llm.next();
		stream.fail({ code: "server_error", message: "500", retryable: true });
		await runner.wait(failed.generation?.id ?? "");

		const aborted = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		await llm.next();
		runner.abort(aborted.generation?.id ?? "");
		await runner.idle();

		expect(llm.streams).toHaveLength(2);
		expect(titleGenerations()).toHaveLength(0);
	});

	it("does not start after a reply whose result could not be saved", async () => {
		const result = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const stream = await llm.next();
		stream.text("Answer");
		// NaN is not JSON, so the content fails MessageContentSchema.
		stream.emit(
			{ type: "part-start", index: 1, partType: "reasoning" },
			{
				type: "part-end",
				index: 1,
				providerMetadata: { mock: { value: Number.NaN } },
			},
		);
		stream.finish();
		await runner.wait(result.generation?.id ?? "");
		await runner.idle();

		expect(getGeneration(db, result.generation?.id ?? "")?.status).toBe(
			"error",
		);
		expect(llm.streams).toHaveLength(1);
		expect(titleGenerations()).toHaveLength(0);
	});

	it("uses the configured title preset", async () => {
		await runner.close();
		({ runner, conversations } = createRunner({
			...baseConfig,
			titleGeneration: { presetId: "title-preset" },
		}));
		await reply();
		const stream = await llm.next();
		expect(stream.request.settings).toEqual({
			provider: "small",
			model: "haiku",
			presetId: "title-preset",
			system: TITLE_SYSTEM_PROMPT,
		});
		expect(stream.request.provider.type).toBe("anthropic");
		await answerTitle(stream, "Preset title");
		expect(getConversation(db, conversationId)?.title).toBe("Preset title");
		expect(titleGenerations()[0]).toMatchObject({
			presetId: "title-preset",
			provider: "small",
			providerSnapshot: { type: "anthropic" },
		});
	});

	it("keeps a title the user set while generating", async () => {
		await reply();
		const stream = await llm.next();
		updateConversation(db, conversationId, { title: "Mine" });
		await answerTitle(stream, "Generated");
		expect(getConversation(db, conversationId)?.title).toBe("Mine");
		expect(titleGenerations()[0]).toMatchObject({
			status: "complete",
			output: text("Generated"),
		});
	});

	it("records a failed title generation without touching the title", async () => {
		await reply();
		const stream = await llm.next();
		stream.text("Partial");
		stream.fail({ code: "rate_limited", message: "429", retryable: true });
		await runner.idle();
		const [generation] = titleGenerations();
		expect(getGeneration(db, generation?.id ?? "")).toMatchObject({
			status: "error",
			output: text("Partial"),
		});
		expect(getConversation(db, conversationId)?.title).toBeNull();
	});

	it("starts only one title generation per conversation at a time", async () => {
		const first = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("A") },
			generate: {},
		});
		const firstStream = await llm.next();
		const second = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("B") },
			generate: {},
		});
		const secondStream = await llm.next();
		firstStream.text("1");
		firstStream.finish();
		await runner.wait(first.generation?.id ?? "");
		secondStream.text("2");
		secondStream.finish();
		await runner.wait(second.generation?.id ?? "");
		expect(titleGenerations()).toHaveLength(1);
		await answerTitle(await llm.next(), "Only one");
	});
});

describe("titleGenerationSettings", () => {
	it("keeps the system prompt of a title preset", () => {
		const settings = titleGenerationSettings(
			{ provider: "mock", model: "m" },
			{
				presets: [
					{
						id: "t",
						name: "T",
						settings: { provider: "x", model: "y", system: "Custom" },
					},
				],
				titleGeneration: { presetId: "t" },
			},
		);
		expect(settings).toEqual({
			provider: "x",
			model: "y",
			presetId: "t",
			system: "Custom",
		});
	});

	it("falls back to the reply settings when the preset is missing", () => {
		expect(
			titleGenerationSettings(
				{ provider: "mock", model: "m", presetId: "p", system: "S" },
				{ presets: [], titleGeneration: { presetId: "gone" } },
			),
		).toEqual({
			provider: "mock",
			model: "m",
			system: TITLE_SYSTEM_PROMPT,
			params: { maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS },
		});
	});

	it("carries the reply's reasoning over to the title generation", () => {
		expect(
			titleGenerationSettings(
				{
					provider: "mock",
					model: "m",
					params: { temperature: 0.2, maxOutputTokens: 100, reasoning: "high" },
				},
				{ presets: [] },
			),
		).toEqual({
			provider: "mock",
			model: "m",
			system: TITLE_SYSTEM_PROMPT,
			params: {
				temperature: 0.2,
				maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS,
				reasoning: "high",
			},
		});
	});

	it("uses the reasoning of a title preset", () => {
		const settings = titleGenerationSettings(
			{ provider: "mock", model: "m", params: { reasoning: "high" } },
			{
				presets: [
					{
						id: "t",
						name: "T",
						settings: {
							provider: "x",
							model: "y",
							params: { reasoning: "none" },
						},
					},
				],
				titleGeneration: { presetId: "t" },
			},
		);
		expect(settings.params).toEqual({ reasoning: "none" });
	});
});

describe("normalizeTitle", () => {
	it("cleans up model output", () => {
		expect(normalizeTitle("\n  Title: **Trip   planning**  \nmore")).toBe(
			"Trip planning",
		);
		expect(normalizeTitle("# 「旅行の計画」")).toBe("旅行の計画");
		expect(normalizeTitle("  \n ")).toBeNull();
		expect(normalizeTitle("x".repeat(200))).toHaveLength(TITLE_MAX_LENGTH);
	});

	it("removes citation markers", () => {
		const marker = citeMarker(["turn0search0"]);
		expect(normalizeTitle(`Trip ${marker} planning ${marker}`)).toBe(
			"Trip planning",
		);
		expect(normalizeTitle(`${marker}\nTrip planning`)).toBe("Trip planning");
		expect(normalizeTitle(`${marker}${marker}\n`)).toBeNull();
	});
});

describe("title regeneration", () => {
	// A completed reply in a conversation that already has a title.
	async function titledReply(settings?: Record<string, string>) {
		updateConversation(db, conversationId, { title: "Old title" });
		const result = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Question") },
			generate: settings === undefined ? {} : { patch: settings },
		});
		const stream = await llm.next();
		stream.text("Answer");
		stream.finish();
		await runner.wait(result.generation?.id ?? "");
		await runner.idle();
		return {
			userId: result.messages[0]?.id ?? "",
			assistantId: result.generation?.assistantMessageId ?? "",
		};
	}

	function title() {
		return getConversation(db, conversationId)?.title;
	}

	it("replaces the title with the new output", async () => {
		const { userId, assistantId } = await titledReply();
		const generation = runner.regenerateTitle(conversationId);
		expect(generation).toMatchObject({
			conversationId,
			purpose: "title",
			status: "running",
			inputMessageIds: [userId, assistantId],
		});
		const stream = await llm.next();
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Question") },
			{ role: "assistant", content: text("Answer") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
		await answerTitle(stream, "New title");
		expect(title()).toBe("New title");
		expect(getGeneration(db, generation.id)?.status).toBe("complete");

		// Another regeneration can start once the first one finished.
		runner.regenerateTitle(conversationId);
		await answerTitle(await llm.next(), "Newer title");
		expect(title()).toBe("Newer title");
	});

	it("keeps a title changed while generating", async () => {
		await titledReply();
		runner.regenerateTitle(conversationId);
		const stream = await llm.next();
		updateConversation(db, conversationId, { title: "Renamed" });
		await answerTitle(stream, "Generated");
		expect(title()).toBe("Renamed");
	});

	it("keeps the current title when the output has none", async () => {
		await titledReply();
		const generation = runner.regenerateTitle(conversationId);
		await answerTitle(await llm.next(), "\n  \n");
		expect(title()).toBe("Old title");
		expect(getGeneration(db, generation.id)?.status).toBe("complete");
	});

	it("uses the displayed branch only", async () => {
		const question = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Question"),
		});
		addMessage(db, {
			conversationId,
			parentId: question.id,
			role: "assistant",
			content: text("Other branch"),
		});
		const shown = addMessage(db, {
			conversationId,
			parentId: question.id,
			role: "assistant",
			content: text("Shown branch"),
		});
		updateConversation(db, conversationId, { activeLeafId: shown.id });

		const generation = runner.regenerateTitle(conversationId);
		expect(generation.inputMessageIds).toEqual([question.id, shown.id]);
		const stream = await llm.next();
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Question") },
			{ role: "assistant", content: text("Shown branch") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
		await answerTitle(stream, "Branch title");
		expect(title()).toBe("Branch title");
	});

	it("inherits the settings resolved at the active leaf", async () => {
		await titledReply({ model: "model-2" });
		runner.regenerateTitle(conversationId);
		const stream = await llm.next();
		expect(stream.request.settings).toEqual({
			provider: "mock",
			model: "model-2",
			system: TITLE_SYSTEM_PROMPT,
			params: { temperature: 0.7, maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS },
		});
		await answerTitle(stream, "Done");
	});

	it("uses the configured title preset", async () => {
		await runner.close();
		({ runner, conversations } = createRunner({
			...baseConfig,
			titleGeneration: { presetId: "title-preset" },
		}));
		await titledReply();
		runner.regenerateTitle(conversationId);
		const stream = await llm.next();
		expect(stream.request.settings).toEqual({
			provider: "small",
			model: "haiku",
			presetId: "title-preset",
			system: TITLE_SYSTEM_PROMPT,
		});
		await answerTitle(stream, "Preset title");
		expect(title()).toBe("Preset title");
	});

	it("starts when the active leaf is a user message", async () => {
		const [message] = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Only a question") },
		}).messages;
		const generation = runner.regenerateTitle(conversationId);
		expect(generation.inputMessageIds).toEqual([message?.id]);
		const stream = await llm.next();
		expect(stream.request.settings).toMatchObject({
			provider: "mock",
			model: "model-1",
		});
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Only a question") },
			{ role: "user", content: text(TITLE_REQUEST) },
		]);
		await answerTitle(stream, "A question");
		expect(title()).toBe("A question");
		expect(getGeneration(db, generation.id)?.status).toBe("complete");
	});

	it("refuses while a title generation of the conversation runs", async () => {
		// The automatic title generation after the first reply.
		await reply();
		const auto = await llm.next();
		expect(() => runner.regenerateTitle(conversationId)).toThrow(
			expect.objectContaining({ code: "title_generation_running" }),
		);
		await answerTitle(auto, "Auto title");

		runner.regenerateTitle(conversationId);
		const manual = await llm.next();
		expect(() => runner.regenerateTitle(conversationId)).toThrow(
			expect.objectContaining({ code: "title_generation_running" }),
		);
		await answerTitle(manual, "Manual title");
		expect(title()).toBe("Manual title");
		expect(titleGenerations()).toHaveLength(2);
	});

	it("refuses while the active leaf is being generated", async () => {
		const result = conversations.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Question") },
			generate: {},
		});
		const stream = await llm.next();
		expect(() => runner.regenerateTitle(conversationId)).toThrow(
			expect.objectContaining({ code: "parent_streaming" }),
		);
		stream.text("Answer");
		stream.finish();
		await runner.wait(result.generation?.id ?? "");
	});

	it("refuses a conversation without messages", () => {
		expect(() => runner.regenerateTitle(conversationId)).toThrow(
			expect.objectContaining({ code: "empty_conversation" }),
		);
		expect(titleGenerations()).toHaveLength(0);
	});

	it("refuses missing and deleted conversations", async () => {
		expect(() => runner.regenerateTitle("missing")).toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
		await titledReply();
		softDeleteConversation(db, conversationId);
		expect(() => runner.regenerateTitle(conversationId)).toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
		expect(titleGenerations()).toHaveLength(0);
	});

	it("refuses while shutting down", async () => {
		await titledReply();
		await runner.close();
		expect(() => runner.regenerateTitle(conversationId)).toThrow(
			expect.objectContaining({ code: "shutting_down" }),
		);
		expect(titleGenerations()).toHaveLength(0);
	});
});
