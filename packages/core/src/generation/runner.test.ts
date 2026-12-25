import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config, GenerationEvent } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatGptAuth } from "../chatgpt/oauth.ts";
import { Providers } from "../config/providers.ts";
import { ConfigStore } from "../config/store.ts";
import { putBlob } from "../db/blobs.ts";
import { createConversation, getConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import {
	getLlmCallRaw,
	getLlmCalls,
	getToolRuns,
	stepTotals,
} from "../db/generation-records.ts";
import { getGeneration } from "../db/generations.ts";
import { addMessage, getMessage, listMessages } from "../db/messages.ts";
import { generations } from "../db/schema.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import { GenerationRequestError, SAVE_FAILED_ERROR_CODE } from "./errors.ts";
import type { PostMessagesInput } from "./prepare.ts";
import { GenerationRunner } from "./runner.ts";
import {
	type MockLlm,
	type MockLlmStream,
	mockLlm,
	settle,
	testProviders,
	withStatus,
} from "./test-helpers.ts";
import type {
	GenerationConfigSource,
	GenerationProviderSource,
} from "./types.ts";

const config: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
		other: { name: "Other LLM", type: "anthropic" },
	},
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: { provider: "mock", model: "model-1", system: "Be brief" },
		},
	],
	defaultPresetId: "preset-1",
};

let invalidatedKeys: string[];
let warnings: string[];

const configSource: GenerationConfigSource = {
	getConfig: () => structuredClone(config),
};

function providerSource(
	apiKey: () => Promise<string | undefined> = async () => "test-key",
): GenerationProviderSource {
	return testProviders(configSource.getConfig, {
		apiKey,
		invalidate: (name) => {
			invalidatedKeys.push(name);
		},
	});
}

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let clock: number;
let conversationId: string;

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function post(input: Omit<PostMessagesInput, "conversationId">) {
	return runner.postMessages({ conversationId, ...input });
}

async function collect(
	iterator: AsyncIterable<GenerationEvent>,
): Promise<GenerationEvent[]> {
	const events: GenerationEvent[] = [];
	for await (const event of iterator) events.push(event);
	return events;
}

function generationCount(): number {
	return db.select().from(generations).all().length;
}

// Sends a user message and lets the reply complete with `reply`.
async function exchange(
	parentId: string | null,
	userText: string,
	reply: string,
) {
	const result = post({
		parentId,
		message: { role: "user", content: text(userText) },
		generate: {},
	});
	const stream = await llm.next();
	stream.text(reply);
	stream.finish();
	await runner.idle();
	const [user, assistant] = result.messages;
	if (user === undefined || assistant === undefined || !result.generation) {
		throw new Error("unexpected result");
	}
	return { user, assistant, generationId: result.generation.id };
}

beforeEach(() => {
	vi.useFakeTimers({
		toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
	});
	db = openMemoryDatabase();
	llm = mockLlm();
	invalidatedKeys = [];
	warnings = [];
	clock = 1000;
	runner = new GenerationRunner({
		db,
		config: configSource,
		providers: providerSource(),
		streamLlm: llm.streamLlm,
		now: () => ++clock,
		logger: { warn: (message) => warnings.push(message) },
	});
	// Titled so that no title generation starts unless a test wants one.
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
	vi.useRealTimers();
});

describe("postMessages", () => {
	it("sends a user message and starts a reply", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Hello") },
			generate: { patch: { params: { temperature: 0.5 } } },
		});
		const [user, assistant] = result.messages;
		expect(result.messages).toHaveLength(2);
		expect(withStatus(db, user)).toMatchObject({
			role: "user",
			parentId: null,
			status: "complete",
			content: text("Hello"),
		});
		expect(withStatus(db, assistant)).toMatchObject({
			role: "assistant",
			parentId: user?.id,
			status: "running",
			content: [],
		});
		expect(result.generation).toEqual({
			id: assistant?.generationId,
			assistantMessageId: assistant?.id,
		});
		const generation = getGeneration(db, result.generation?.id ?? "");
		expect(generation).toMatchObject({
			conversationId,
			purpose: "reply",
			status: "running",
			presetId: "preset-1",
			provider: "mock",
			model: "model-1",
			settings: {
				provider: "mock",
				model: "model-1",
				presetId: "preset-1",
				system: "Be brief",
				params: { temperature: 0.5 },
			},
			providerSnapshot: {
				type: "openai-compatible",
				baseURL: "http://llm.test/v1",
			},
			inputMessageIds: [user?.id],
			output: null,
		});
		expect(getConversation(db, conversationId)?.activeLeafId).toBe(
			assistant?.id,
		);

		const stream = await llm.next();
		expect(stream.request.provider).toEqual({
			type: "openai-compatible",
			baseURL: "http://llm.test/v1",
			apiKey: "test-key",
		});
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("Hello") },
		]);
		expect(stream.request.settings).toEqual(generation?.settings);

		stream.text("Hi", " there");
		stream.finish("stop", { inputTokens: 3, outputTokens: 4 });
		await runner.wait(result.generation?.id ?? "");

		expect(withStatus(db, getMessage(db, assistant?.id ?? ""))).toMatchObject({
			status: "complete",
			content: text("Hi there"),
		});
		const finished = getGeneration(db, result.generation?.id ?? "");
		expect(finished).toMatchObject({
			status: "complete",
			error: null,
			output: text("Hi there"),
		});
		const id = result.generation?.id ?? "";
		expect(getLlmCallsWithContext(db, id)).toEqual([
			{
				call: 0,
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
				usage: { inputTokens: 3, outputTokens: 4 },
				finishReason: "stop",
				outputStart: 0,
				outputEnd: 1,
				context: expect.any(Object),
				elidedToolResults: 0,
			},
		]);
		expect(getToolRuns(db, id)).toEqual([]);
		expect(finished?.finishedAt).toBeGreaterThan(finished?.startedAt ?? 0);
		const raw = getLlmCallRaw(db, id, 0);
		expect(raw?.requestBody).toBe('{"mock":true}');
		expect(raw?.attempts.at(-1)?.responseChunks).toHaveLength(
			stream.rawData.responseChunks.length,
		);
	});

	it("records the provider's display name in the snapshot", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Hello") },
			generate: { patch: { provider: "other", model: "m" } },
		});
		expect(
			getGeneration(db, result.generation?.id ?? "")?.providerSnapshot,
		).toEqual({ name: "Other LLM", type: "anthropic" });
		(await llm.next()).finish();
		await runner.idle();
	});

	it("continues a conversation under the previous reply", async () => {
		const first = await exchange(null, "One", "Reply one");
		const result = post({
			parentId: first.assistant.id,
			message: { role: "user", content: text("Two") },
			generate: {},
		});
		const [user, assistant] = result.messages;
		expect(user?.parentId).toBe(first.assistant.id);
		expect(
			getGeneration(db, result.generation?.id ?? "")?.inputMessageIds,
		).toEqual([first.user.id, first.assistant.id, user?.id]);
		const stream = await llm.next();
		expect(stream.request.messages).toEqual([
			{ role: "user", content: text("One") },
			{ role: "assistant", content: text("Reply one") },
			{ role: "user", content: text("Two") },
		]);
		expect(getConversation(db, conversationId)?.activeLeafId).toBe(
			assistant?.id,
		);
	});

	it("omits the reasoning of replies other providers wrote", async () => {
		const reasoning = (value: string) => ({
			type: "reasoning" as const,
			text: value,
		});
		const question = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("Q0"),
		});
		// Without a generation, like an imported message.
		let parentId = addMessage(db, {
			conversationId,
			parentId: question.id,
			role: "assistant",
			content: [reasoning("R0"), ...text("A0")],
		}).id;
		const reply = async (provider: string, n: number) => {
			const { generation } = post({
				parentId,
				message: { role: "user", content: text(`Q${n}`) },
				generate: { patch: { provider } },
			});
			const stream = await llm.next();
			stream.emit(
				{ type: "part-start", index: 0, partType: "reasoning" },
				{ type: "delta", index: 0, text: `R${n}` },
				{ type: "part-end", index: 0 },
				{ type: "part-start", index: 1, partType: "text" },
				{ type: "delta", index: 1, text: `A${n}` },
				{ type: "part-end", index: 1 },
			);
			stream.finish();
			await runner.idle();
			parentId = generation?.assistantMessageId ?? "";
			return { id: generation?.id ?? "", messages: stream.request.messages };
		};
		const first = await reply("mock", 1);
		const second = await reply("other", 2);
		const third = await reply("mock", 3);
		const fourth = await reply("mock", 4);

		const user = (n: number) => ({ role: "user", content: text(`Q${n}`) });
		const full = (n: number) => ({
			role: "assistant",
			content: [reasoning(`R${n}`), ...text(`A${n}`)],
		});
		const textOnly = (n: number) => ({
			role: "assistant",
			content: text(`A${n}`),
		});
		const start = [user(0), full(0), user(1)];
		expect(first.messages).toEqual(start);
		expect(second.messages).toEqual([...start, textOnly(1), user(2)]);
		expect(third.messages).toEqual([
			...start,
			full(1),
			user(2),
			textOnly(2),
			user(3),
		]);
		// What a reply was given is sent the same before its reasoning later,
		// which providers may check.
		expect(fourth.messages).toEqual([...third.messages, full(3), user(4)]);

		const context = getLlmCallsWithContext(db, second.id)[0]?.context;
		expect(context?.messages[3]?.parts).toEqual([
			{
				ref: { message: expect.any(String), part: 0 },
				treatment: { type: "omitted" },
			},
			{ ref: { message: expect.any(String), part: 1 } },
		]);
	});

	it("saves the provider metadata of texts and sends it to their provider only", async () => {
		const metadata = {
			openai: { itemId: "msg_1", phase: "final_answer" },
		};
		const first = post({
			parentId: null,
			message: { role: "user", content: text("Q1") },
			generate: {},
		});
		const stream = await llm.next();
		stream.emit(
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "A1" },
			{ type: "part-end", index: 0, providerMetadata: metadata },
		);
		stream.finish();
		await runner.idle();
		const parentId = first.generation?.assistantMessageId ?? "";
		const answer = [{ type: "text", text: "A1", providerMetadata: metadata }];
		expect(getMessage(db, parentId)?.content).toEqual(answer);
		expect(getGeneration(db, first.generation?.id ?? "")?.output).toEqual(
			answer,
		);

		const sentAnswer = async (provider: string) => {
			post({
				parentId,
				message: { role: "user", content: text("Q2") },
				generate: { patch: { provider } },
			});
			const next = await llm.next();
			next.text("A2");
			next.finish();
			await runner.idle();
			return next.request.messages[1];
		};
		expect(await sentAnswer("mock")).toEqual({
			role: "assistant",
			content: answer,
		});
		expect(await sentAnswer("other")).toEqual({
			role: "assistant",
			content: text("A1"),
		});
	});

	it("edits a user message by adding a sibling", async () => {
		const first = await exchange(null, "Original", "Reply");
		const result = post({
			parentId: first.user.parentId,
			message: { role: "user", content: text("Edited") },
			generate: {},
		});
		const [user, assistant] = result.messages;
		expect(user).toMatchObject({ parentId: null, content: text("Edited") });
		expect(assistant?.parentId).toBe(user?.id);
		expect(getMessage(db, first.user.id)?.content).toEqual(text("Original"));
		expect(withStatus(db, getMessage(db, first.assistant.id))?.status).toBe(
			"complete",
		);
		expect(
			getGeneration(db, result.generation?.id ?? "")?.inputMessageIds,
		).toEqual([user?.id]);
		expect(getConversation(db, conversationId)?.activeLeafId).toBe(
			assistant?.id,
		);
		expect(listMessages(db, conversationId)).toHaveLength(4);
	});

	it("regenerates under the parent user message without adding a message", async () => {
		const first = await exchange(null, "Question", "Answer");
		const result = post({
			parentId: first.user.id,
			generate: { patch: { model: "model-2" } },
		});
		expect(result.messages).toHaveLength(1);
		const [assistant] = result.messages;
		expect(withStatus(db, assistant)).toMatchObject({
			role: "assistant",
			parentId: first.user.id,
			status: "running",
		});
		const generation = getGeneration(db, result.generation?.id ?? "");
		expect(generation?.inputMessageIds).toEqual([first.user.id]);
		// Inherited from the sibling's ancestor chain: the default preset, with
		// the requested change applied.
		expect(generation?.settings).toMatchObject({
			model: "model-2",
			system: "Be brief",
		});
		expect(getConversation(db, conversationId)?.activeLeafId).toBe(
			assistant?.id,
		);
		expect(listMessages(db, conversationId)).toHaveLength(3);
	});

	it("inherits the settings of the nearest ancestor generation", async () => {
		const first = post({
			parentId: null,
			message: { role: "user", content: text("A") },
			generate: { patch: { system: "Custom" } },
		});
		const stream = await llm.next();
		stream.text("B");
		stream.finish();
		await runner.idle();
		const result = post({
			parentId: first.generation?.assistantMessageId ?? null,
			message: { role: "user", content: text("C") },
			generate: {},
		});
		expect(
			getGeneration(db, result.generation?.id ?? "")?.settings.system,
		).toBe("Custom");
	});

	it("adds an assistant message by hand without generating", () => {
		const user = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
		}).messages[0];
		const result = post({
			parentId: user?.id ?? null,
			message: { role: "assistant", content: text("Written by hand") },
		});
		expect(result.generation).toBeUndefined();
		expect(result.messages.map((m) => withStatus(db, m))).toEqual([
			expect.objectContaining({
				role: "assistant",
				parentId: user?.id,
				status: "complete",
				generationId: null,
				content: text("Written by hand"),
			}),
		]);
		expect(getConversation(db, conversationId)?.activeLeafId).toBe(
			result.messages[0]?.id,
		);
		expect(generationCount()).toBe(0);
		expect(llm.streams).toHaveLength(0);
	});

	it("adds a user message only", () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Note") },
		});
		expect(result.generation).toBeUndefined();
		expect(result.messages.map((m) => withStatus(db, m))).toEqual([
			expect.objectContaining({
				role: "user",
				parentId: null,
				status: "complete",
			}),
		]);
		expect(getConversation(db, conversationId)?.activeLeafId).toBe(
			result.messages[0]?.id,
		);
		expect(generationCount()).toBe(0);
	});

	describe("generation position", () => {
		function expectPositionError(fn: () => unknown) {
			expect(fn).toThrow(
				expect.objectContaining({
					name: "GenerationRequestError",
					code: "invalid_generation_position",
				}),
			);
		}

		it("rejects generating after an added assistant message", async () => {
			const first = await exchange(null, "Q", "A");
			const before = listMessages(db, conversationId).length;
			expectPositionError(() =>
				post({
					parentId: first.user.id,
					message: { role: "assistant", content: text("Prefill") },
					generate: {},
				}),
			);
			// The transaction is rolled back.
			expect(listMessages(db, conversationId)).toHaveLength(before);
			expect(getConversation(db, conversationId)?.activeLeafId).toBe(
				first.assistant.id,
			);
		});

		it("rejects regenerating under an assistant message", async () => {
			const first = await exchange(null, "Q", "A");
			expectPositionError(() =>
				post({ parentId: first.assistant.id, generate: {} }),
			);
			expect(generationCount()).toBe(1);
		});

		it("rejects generating at the root without a message", () => {
			expectPositionError(() => post({ parentId: null, generate: {} }));
			expect(generationCount()).toBe(0);
		});
	});

	describe("file parts", () => {
		it("rejects a file part whose blob is not stored", () => {
			const missing = "0".repeat(64);
			expect(() =>
				post({
					parentId: null,
					message: {
						role: "user",
						content: [
							{ type: "file", blobHash: missing, mediaType: "image/png" },
							...text("What is this?"),
						],
					},
					generate: {},
				}),
			).toThrow(
				expect.objectContaining({
					constructor: RepositoryError,
					code: "invalid_reference",
				}),
			);
			expect(listMessages(db, conversationId)).toHaveLength(0);
			expect(generationCount()).toBe(0);
		});

		it("takes a file part whose blob is stored", () => {
			const hash = putBlob(db, {
				data: new Uint8Array([1, 2, 3]),
				mediaType: "image/png",
			});
			const result = post({
				parentId: null,
				message: {
					role: "user",
					content: [{ type: "file", blobHash: hash, mediaType: "image/png" }],
				},
			});
			expect(result.messages[0]?.content).toEqual([
				{ type: "file", blobHash: hash, mediaType: "image/png" },
			]);
		});
	});

	describe("asides", () => {
		function askAside(parentId: string, quote = "A", generate = true) {
			return post({
				parentId,
				message: {
					role: "user",
					content: text(`> ${quote}\n\nMore?`),
					aside: { quote },
				},
				...(generate ? { generate: {} } : {}),
			});
		}

		function activeLeaf() {
			return getConversation(db, conversationId)?.activeLeafId;
		}

		function expectInvalidAside(fn: () => unknown) {
			expect(fn).toThrow(
				expect.objectContaining({
					name: "GenerationRequestError",
					code: "invalid_aside",
				}),
			);
		}

		it("keeps the active leaf when an aside starts with a reply", async () => {
			const first = await exchange(null, "Q", "A");
			const result = askAside(first.assistant.id);
			expect(result.messages[0]).toMatchObject({
				parentId: first.assistant.id,
				aside: { quote: "A" },
			});
			expect(result.messages[1]?.aside).toBeNull();
			expect(activeLeaf()).toBe(first.assistant.id);
			const stream = await llm.next();
			stream.text("Detail");
			stream.finish();
			await runner.idle();
			expect(activeLeaf()).toBe(first.assistant.id);
		});

		it("keeps the active leaf for an aside root added without generating", async () => {
			const first = await exchange(null, "Q", "A");
			askAside(first.assistant.id, "A", false);
			expect(activeLeaf()).toBe(first.assistant.id);
		});

		it("keeps the active leaf for follow-ups and regenerations inside an aside", async () => {
			const first = await exchange(null, "Q", "A");
			const root = askAside(first.assistant.id);
			const stream = await llm.next();
			stream.text("Detail");
			stream.finish();
			await runner.idle();
			const asideReply = root.generation?.assistantMessageId ?? "";
			const followUp = await exchange(asideReply, "And?", "More");
			expect(followUp.user.aside).toBeNull();
			expect(activeLeaf()).toBe(first.assistant.id);

			const regenerated = post({ parentId: followUp.user.id, generate: {} });
			expect(regenerated.generation).toBeDefined();
			expect(activeLeaf()).toBe(first.assistant.id);
			(await llm.next()).finish();
			await runner.idle();

			post({ parentId: root.messages[0]?.id ?? "", generate: {} });
			expect(activeLeaf()).toBe(first.assistant.id);
			(await llm.next()).finish();
			await runner.idle();
		});

		it("still moves the active leaf on the main thread", async () => {
			const first = await exchange(null, "Q", "A");
			askAside(first.assistant.id);
			(await llm.next()).finish();
			await runner.idle();
			const second = await exchange(first.assistant.id, "Q2", "A2");
			expect(activeLeaf()).toBe(second.assistant.id);
			const note = post({
				parentId: second.assistant.id,
				message: { role: "user", content: text("Note") },
			});
			expect(activeLeaf()).toBe(note.messages[0]?.id);
		});

		it("rejects an aside mark in the wrong place", async () => {
			const first = await exchange(null, "Q", "A");
			const before = listMessages(db, conversationId).length;
			expectInvalidAside(() =>
				post({
					parentId: first.user.id,
					message: {
						role: "assistant",
						content: text("x"),
						aside: { quote: "Q" },
					},
				}),
			);
			expectInvalidAside(() => askAside(first.user.id, "Q"));
			expectInvalidAside(() =>
				post({
					parentId: null,
					message: { role: "user", content: text("x"), aside: { quote: "q" } },
					generate: {},
				}),
			);
			expectInvalidAside(() => askAside(first.assistant.id, ""));
			expectInvalidAside(() => askAside(first.assistant.id, "a".repeat(10001)));
			expect(listMessages(db, conversationId)).toHaveLength(before);
			expect(generationCount()).toBe(1);
			expect(
				askAside(first.assistant.id, "a".repeat(10000), false).messages,
			).toHaveLength(1);
		});

		it("rejects an aside under a streaming reply with parent_streaming", async () => {
			const result = post({
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			await llm.next();
			expect(() =>
				askAside(result.generation?.assistantMessageId ?? ""),
			).toThrow(expect.objectContaining({ code: "parent_streaming" }));
		});
	});

	it("records that the user saw the conversation", async () => {
		expect(getConversation(db, conversationId)?.seenAt).toBeNull();
		const { user } = await exchange(null, "Q", "A");
		const seenAt = getConversation(db, conversationId)?.seenAt;
		expect(seenAt).toBe(user.createdAt);
		post({ parentId: user.id, generate: {} });
		expect(getConversation(db, conversationId)?.seenAt).toBeGreaterThan(
			seenAt ?? Number.POSITIVE_INFINITY,
		);
		await llm.next();
	});

	it("leaves seen_at alone when the request fails", () => {
		expect(() => post({ parentId: "missing", generate: {} })).toThrow();
		expect(getConversation(db, conversationId)?.seenAt).toBeNull();
	});

	it("rejects invalid requests", () => {
		expect(() => post({ parentId: null })).toThrow(
			expect.objectContaining({ code: "empty_request" }),
		);
		expect(() =>
			runner.postMessages({
				conversationId: "missing",
				parentId: null,
				message: { role: "user", content: text("x") },
			}),
		).toThrow(expect.objectContaining({ code: "not_found" }));
		expect(() => post({ parentId: "missing", generate: {} })).toThrow(
			RepositoryError,
		);
		expect(() =>
			post({
				parentId: null,
				message: { role: "user", content: text("x") },
				generate: { patch: { provider: "unknown" } },
			}),
		).toThrow(GenerationRequestError);
		expect(() =>
			post({
				parentId: null,
				message: { role: "user", content: text("x") },
				generate: { patch: { model: 1 } },
			}),
		).toThrow(expect.objectContaining({ code: "invalid_settings" }));
		expect(listMessages(db, conversationId)).toHaveLength(0);
		expect(generationCount()).toBe(0);
	});

	it("reports a missing provider whose ID is a property of Object", () => {
		expect(() =>
			post({
				parentId: null,
				message: { role: "user", content: text("x") },
				generate: { patch: { provider: "constructor" } },
			}),
		).toThrow(expect.objectContaining({ code: "provider_not_found" }));
		expect(listMessages(db, conversationId)).toHaveLength(0);
		expect(generationCount()).toBe(0);
	});
});

describe("events", () => {
	it("numbers events and replays from a given seq", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Hi") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		const all = collect(runner.events(id));
		const stream = await llm.next();
		stream.emit({ type: "retrying", attempt: 1, delayMs: 1000, reason: "429" });
		stream.text("a", "b");
		await settle();
		const resumed = collect(runner.events(id, { after: 4 }));
		stream.finish("length");
		await runner.wait(id);

		const events = await all;
		expect(events.map((e) => [e.seq, e.type])).toEqual([
			[1, "started"],
			[2, "llm-call-start"],
			[3, "retrying"],
			[4, "part-start"],
			[5, "delta"],
			[6, "delta"],
			[7, "part-end"],
			[8, "usage"],
			[9, "finished"],
		]);
		expect(events[0]).toMatchObject({
			type: "started",
			generationId: id,
			conversationId,
			purpose: "reply",
			messageId: result.generation?.assistantMessageId,
		});
		// Sent without tools too.
		expect(events[1]).toEqual({
			seq: 2,
			type: "llm-call-start",
			call: 0,
			elidedToolResults: 0,
		});
		expect(events[2]).toMatchObject({ attempt: 1, delayMs: 1000 });
		expect(events[3]).toMatchObject({ index: 0, partType: "text" });
		expect(events[4]).toMatchObject({ index: 0, text: "a" });
		expect(events[8]).toMatchObject({
			finishReason: "length",
			usage: { inputTokens: 1, outputTokens: 2 },
			content: text("ab"),
		});
		expect((await resumed).map((e) => e.seq)).toEqual([5, 6, 7, 8, 9]);
	});

	it("serves finished generations from the buffer, then from the database", async () => {
		const { generationId, assistant } = await exchange(null, "Q", "Answer");
		const replay = await collect(runner.events(generationId));
		expect(replay.map((e) => e.type)).toEqual([
			"started",
			"llm-call-start",
			"part-start",
			"delta",
			"part-end",
			"usage",
			"finished",
		]);
		expect(await collect(runner.events(generationId, { after: 7 }))).toEqual(
			[],
		);

		vi.advanceTimersByTime(60_000);
		const snapshot = await collect(runner.events(generationId, { after: 3 }));
		expect(snapshot).toEqual([
			{
				seq: 0,
				type: "finished",
				finishReason: "stop",
				usage: { inputTokens: 1, outputTokens: 2 },
				content: text("Answer"),
			},
		]);
		expect(getMessage(db, assistant.id)?.content).toEqual(text("Answer"));
	});

	it("describes stored errors and aborts in the snapshot event", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		const stream = await llm.next();
		stream.fail({
			code: "invalid_request",
			message: "Bad request",
			status: 400,
			details: { error: "bad" },
			retryable: false,
		});
		await runner.wait(id);
		vi.advanceTimersByTime(60_000);
		expect(await collect(runner.events(id))).toEqual([
			{
				seq: 0,
				type: "error",
				error: {
					code: "invalid_request",
					message: "Bad request",
					status: 400,
					details: { error: "bad" },
				},
				content: [],
			},
		]);
	});

	it("throws not_found for unknown generations", () => {
		expect(() => runner.events("missing")).toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
	});
});

describe("execution", () => {
	it("saves partial content and raw data about once a second", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		const messageId = result.generation?.assistantMessageId ?? "";
		const stream = await llm.next();
		stream.emit(
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text: "thinking" },
			{
				type: "part-end",
				index: 0,
				providerMetadata: { anthropic: { signature: "sig" } },
			},
			{ type: "part-start", index: 1, partType: "text" },
			{ type: "delta", index: 1, text: "Par" },
		);
		await settle();
		expect(getMessage(db, messageId)?.content).toEqual([]);
		expect(getLlmCallRaw(db, id, 0)).toBeUndefined();

		vi.advanceTimersByTime(1000);
		expect(withStatus(db, getMessage(db, messageId))).toMatchObject({
			status: "running",
			content: [
				{
					type: "reasoning",
					text: "thinking",
					providerMetadata: { anthropic: { signature: "sig" } },
				},
				{ type: "text", text: "Par" },
			],
		});
		expect(
			getLlmCallRaw(db, id, 0)?.attempts.at(-1)?.responseChunks,
		).toHaveLength(5);

		stream.emit({ type: "delta", index: 1, text: "tial" });
		await settle();
		vi.advanceTimersByTime(1000);
		expect(getMessage(db, messageId)?.content[1]).toEqual({
			type: "text",
			text: "Partial",
		});
		expect(
			getLlmCallRaw(db, id, 0)?.attempts.at(-1)?.responseChunks,
		).toHaveLength(6);
		expect(getGeneration(db, id)?.output).toBeNull();
		stream.finish();
		await runner.wait(id);
		const content = getMessage(db, messageId)?.content;
		expect(content).toHaveLength(2);
		expect(getGeneration(db, id)?.output).toEqual(content);
	});

	it("aborts a generation and keeps the partial content", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		const events = collect(runner.events(id));
		const stream = await llm.next();
		stream.emit(
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Half" },
		);
		await settle();
		expect(runner.isRunning(id)).toBe(true);
		expect(runner.abort(id)).toBe(true);
		await runner.wait(id);

		expect(stream.request.signal?.aborted).toBe(true);
		expect(runner.isRunning(id)).toBe(false);
		expect(runner.abort(id)).toBe(false);
		expect(
			withStatus(
				db,
				getMessage(db, result.generation?.assistantMessageId ?? ""),
			),
		).toMatchObject({ status: "aborted", content: text("Half") });
		expect(getGeneration(db, id)).toMatchObject({
			status: "aborted",
			error: null,
			output: text("Half"),
		});
		expect(stepTotals(getLlmCalls(db, id))).toEqual({
			usage: null,
			finishReason: null,
			elidedToolResults: 0,
		});
		expect(getGeneration(db, id)?.finishedAt).not.toBeNull();
		expect((await events).at(-1)).toEqual({
			seq: 5,
			type: "aborted",
			content: text("Half"),
		});
	});

	it("aborts before the request starts", async () => {
		let release: (() => void) | undefined;
		const slow = new GenerationRunner({
			db,
			config: configSource,
			providers: providerSource(
				() =>
					new Promise((resolve) => {
						release = () => resolve("key");
					}),
			),
			streamLlm: llm.streamLlm,
			logger: { warn: () => {} },
		});
		const result = slow.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		await settle();
		expect(slow.abort(id)).toBe(true);
		release?.();
		await slow.wait(id);
		expect(llm.streams).toHaveLength(0);
		expect(getGeneration(db, id)).toMatchObject({
			status: "aborted",
			output: [],
		});
		await slow.close();
	});

	it("records errors from the provider", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		const stream = await llm.next();
		stream.rawData.attempts = [
			{ startedAt: 0, finishedAt: 1, status: 429, error: "rate limited" },
			{ startedAt: 2, finishedAt: 3, status: 200 },
		];
		stream.text("Some");
		stream.fail({
			code: "stream_error",
			message: "Connection lost",
			details: { type: "overloaded" },
			retryable: false,
		});
		const events = collect(runner.events(id));
		await runner.wait(id);

		expect(
			withStatus(
				db,
				getMessage(db, result.generation?.assistantMessageId ?? ""),
			),
		).toMatchObject({ status: "error", content: text("Some") });
		const generation = getGeneration(db, id);
		expect(generation?.status).toBe("error");
		expect(generation?.output).toEqual(text("Some"));
		expect(getLlmCalls(db, id).map((call) => call.attempts)).toEqual([
			stream.rawData.attempts,
		]);
		expect(generation?.error).toEqual({
			code: "stream_error",
			message: "Connection lost",
			details: { type: "overloaded" },
		});
		expect(
			getLlmCallRaw(db, id, 0)?.attempts.at(-1)?.responseChunks.length,
		).toBeGreaterThan(0);
		expect((await events).at(-1)).toMatchObject({
			type: "error",
			error: { code: "stream_error", message: "Connection lost" },
			content: text("Some"),
		});
	});

	it("invalidates the API key after an authentication failure", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: { patch: { provider: "other", model: "m" } },
		});
		const id = result.generation?.id ?? "";
		const stream = await llm.next();
		stream.rawData.attempts = [
			{ startedAt: 0, finishedAt: 1, status: 503, error: "unavailable" },
			{ startedAt: 2, finishedAt: 3, status: 401, error: "unauthorized" },
		];
		stream.fail({
			code: "authentication_failed",
			message: "Invalid API key",
			status: 401,
			retryable: false,
		});
		const events = collect(runner.events(id));
		await runner.wait(id);
		expect(invalidatedKeys).toEqual(["other"]);
		expect(getGeneration(db, id)?.status).toBe("error");
		expect((await events).at(-1)).toMatchObject({
			type: "error",
			error: { code: "authentication_failed" },
		});
		// The generation is not retried.
		expect(llm.streams).toHaveLength(1);
	});

	it("keeps the API key after other failures", async () => {
		for (const code of ["rate_limited", "stream_error"] as const) {
			const result = post({
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			const stream = await llm.next();
			stream.fail({ code, message: "failed", retryable: false });
			await runner.wait(result.generation?.id ?? "");
		}
		const aborted = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		await llm.next();
		runner.abort(aborted.generation?.id ?? "");
		await runner.wait(aborted.generation?.id ?? "");
		await exchange(null, "Q", "A");
		expect(invalidatedKeys).toEqual([]);
	});

	it("fails when the API key cannot be resolved", async () => {
		const failing = new GenerationRunner({
			db,
			config: configSource,
			providers: providerSource(async () => {
				throw new Error("command failed");
			}),
			streamLlm: llm.streamLlm,
			logger: { warn: () => {} },
		});
		const result = failing.postMessages({
			conversationId,
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		await failing.wait(id);
		expect(llm.streams).toHaveLength(0);
		expect(getGeneration(db, id)).toMatchObject({
			status: "error",
			output: [],
		});
		expect(getGeneration(db, id)?.error).toEqual({
			code: "invalid_config",
			message: "command failed",
		});
		expect(
			withStatus(
				db,
				getMessage(db, result.generation?.assistantMessageId ?? ""),
			)?.status,
		).toBe("error");
		await failing.close();
	});

	it("fails with authentication_failed when a chatgpt provider is not signed in", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "caw-runner-"));
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({
				providers: { g: { type: "chatgpt" } },
				presets: [
					{
						id: "p",
						name: "ChatGPT",
						settings: { provider: "g", model: "gpt-x" },
					},
				],
				defaultPresetId: "p",
			}),
		);
		const logger = { warn: () => {} };
		const auth = new ChatGptAuth({
			path: join(dataDir, "chatgpt-auth.json"),
			logger,
			fetch: async () => {
				throw new Error("unexpected request");
			},
		});
		const requestRefresh = vi.spyOn(auth, "requestRefresh");
		const store = ConfigStore.open({
			dataDir,
			env: {},
			watch: false,
			logger,
		});
		const signedOut = new GenerationRunner({
			db,
			config: store,
			providers: new Providers({
				config: store,
				env: {},
				logger,
				chatgptAuth: auth,
			}),
			streamLlm: llm.streamLlm,
			logger,
		});
		try {
			const result = signedOut.postMessages({
				conversationId,
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			const id = result.generation?.id ?? "";
			await signedOut.wait(id);
			expect(llm.streams).toHaveLength(0);
			expect(getGeneration(db, id)?.status).toBe("error");
			expect(getGeneration(db, id)?.error).toEqual({
				code: "authentication_failed",
				message:
					'Provider "g" is not signed in to ChatGPT. Sign in with ChatGPT in Settings → Providers.',
			});
			expect(requestRefresh).toHaveBeenCalledWith("g");
		} finally {
			await signedOut.close();
			store.close();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	it("keeps a key with a line break out of the generation's error", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "caw-runner-"));
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({
				providers: {
					local: {
						type: "openai-compatible",
						baseURL: "http://llm.test/v1",
						apiKey: { env: "LLM_KEY" },
					},
				},
				presets: [
					{
						id: "p",
						name: "Local",
						settings: { provider: "local", model: "m" },
					},
				],
				defaultPresetId: "p",
			}),
		);
		const logger = { warn: () => {} };
		const store = ConfigStore.open({
			dataDir,
			env: {},
			watch: false,
			logger,
		});
		// With the real adapter, whose fetch would quote the key in its error.
		const invalidKey = new GenerationRunner({
			db,
			config: store,
			providers: new Providers({
				config: store,
				env: { LLM_KEY: "sk-first\nsecond-memo" },
				logger,
			}),
			logger,
		});
		try {
			const result = invalidKey.postMessages({
				conversationId,
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			const id = result.generation?.id ?? "";
			await invalidKey.wait(id);
			const error = getGeneration(db, id)?.error;
			expect(error).toEqual({
				code: "invalid_config",
				message: expect.stringContaining("environment variable LLM_KEY"),
			});
			expect(JSON.stringify(error)).not.toContain("sk-first");
			expect(JSON.stringify(error)).not.toContain("second-memo");
		} finally {
			await invalidKey.close();
			store.close();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	it("treats a stream that ends without finishing as an error", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const id = result.generation?.id ?? "";
		const stream = await llm.next();
		stream.text("cut");
		stream.close();
		await runner.wait(id);
		expect(getGeneration(db, id)?.status).toBe("error");
		expect(getGeneration(db, id)?.error?.code).toBe("stream_error");
	});

	describe("when the result cannot be saved", () => {
		// NaN is not JSON, so the content fails MessageContentSchema.
		function emitUnsavablePart(stream: MockLlmStream, index: number) {
			stream.emit(
				{ type: "part-start", index, partType: "reasoning" },
				{
					type: "part-end",
					index,
					providerMetadata: { mock: { value: Number.NaN } },
				},
			);
		}

		it("stores only the error status and reports save_failed", async () => {
			const result = post({
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			const id = result.generation?.id ?? "";
			const messageId = result.generation?.assistantMessageId ?? "";
			const events = collect(runner.events(id));
			const stream = await llm.next();
			stream.text("Saved");
			await settle();
			vi.advanceTimersByTime(1000);
			expect(getMessage(db, messageId)?.content).toEqual(text("Saved"));
			emitUnsavablePart(stream, 1);
			stream.finish();
			await runner.wait(id);

			expect(withStatus(db, getMessage(db, messageId))).toMatchObject({
				status: "error",
				content: text("Saved"),
			});
			const generation = getGeneration(db, id);
			expect(generation).toMatchObject({
				status: "error",
				output: null,
			});
			// The call stays as the last flush saved it.
			expect(getLlmCallsWithContext(db, id)).toEqual([
				{
					call: 0,
					startedAt: expect.any(Number),
					attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
					outputStart: 0,
					context: expect.any(Object),
					elidedToolResults: 0,
				},
			]);
			expect(generation?.finishedAt).not.toBeNull();
			const error = generation?.error;
			expect(error?.code).toBe(SAVE_FAILED_ERROR_CODE);
			expect(error?.message).toContain("Failed to save the result");
			const last = (await events).at(-1);
			expect(last).toEqual({
				seq: expect.any(Number),
				type: "error",
				error,
				content: text("Saved"),
			});

			vi.advanceTimersByTime(60_000);
			expect(await collect(runner.events(id))).toEqual([
				{ seq: 0, type: "error", error, content: text("Saved") },
			]);
		});

		it("reports save_failed when even the status cannot be saved", async () => {
			const result = post({
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			const id = result.generation?.id ?? "";
			const events = collect(runner.events(id));
			const stream = await llm.next();
			stream.text("Lost");
			await settle();
			db.$client.close();
			stream.finish();
			await runner.wait(id);

			expect((await events).at(-1)).toEqual({
				seq: expect.any(Number),
				type: "error",
				error: {
					code: SAVE_FAILED_ERROR_CODE,
					message: expect.stringContaining("Failed to save the result"),
				},
				content: null,
			});
			expect(warnings).toEqual([
				expect.stringContaining("Failed to save the result"),
				expect.stringContaining("Failed to save the error status"),
			]);
		});
	});

	it("runs generations in parallel", async () => {
		const otherId = createConversation(db, { title: "Other", now: 2 }).id;
		const a = post({
			parentId: null,
			message: { role: "user", content: text("A") },
			generate: {},
		});
		const b = runner.postMessages({
			conversationId: otherId,
			parentId: null,
			message: { role: "user", content: text("B") },
			generate: {},
		});
		const streamA = await llm.next();
		const streamB = await llm.next();
		const idA = a.generation?.id ?? "";
		const idB = b.generation?.id ?? "";
		const eventsA = collect(runner.events(idA));
		const eventsB = collect(runner.events(idB));
		streamA.emit({ type: "part-start", index: 0, partType: "text" });
		streamB.text("from B");
		streamA.emit({ type: "delta", index: 0, text: "from A" });
		streamB.finish();
		await runner.wait(idB);
		expect(runner.isRunning(idA)).toBe(true);
		expect(getGeneration(db, idB)?.status).toBe("complete");
		expect(getGeneration(db, idA)?.status).toBe("running");
		streamA.emit({ type: "part-end", index: 0 });
		streamA.finish();
		await runner.idle();

		expect(
			getMessage(db, a.generation?.assistantMessageId ?? "")?.content,
		).toEqual(text("from A"));
		expect(
			getMessage(db, b.generation?.assistantMessageId ?? "")?.content,
		).toEqual(text("from B"));
		expect((await eventsA).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
		expect((await eventsB).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
		expect((await eventsA).at(-1)).toMatchObject({ content: text("from A") });
	});
});

describe("close", () => {
	it("aborts running generations", async () => {
		const result = post({
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		await llm.next();
		await runner.close();
		expect(getGeneration(db, result.generation?.id ?? "")?.status).toBe(
			"aborted",
		);
	});

	it("starts no title generation for a reply finishing while closing", async () => {
		const untitledId = createConversation(db, { now: 2 }).id;
		const result = runner.postMessages({
			conversationId: untitledId,
			parentId: null,
			message: { role: "user", content: text("Q") },
			generate: {},
		});
		const stream = await llm.next();
		stream.text("A");
		stream.finish();
		await runner.close();
		expect(getGeneration(db, result.generation?.id ?? "")?.status).toBe(
			"complete",
		);
		expect(
			db
				.select()
				.from(generations)
				.all()
				.filter((g) => g.purpose === "title"),
		).toEqual([]);
		expect(llm.streams).toHaveLength(1);
		expect(getConversation(db, untitledId)?.title).toBeNull();
	});

	it("rejects generation requests after closing", async () => {
		await runner.close();
		let error: unknown;
		try {
			post({
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(GenerationRequestError);
		expect(error).toMatchObject({ code: "shutting_down" });
		await settle();
		expect(llm.streams).toHaveLength(0);
		expect(generationCount()).toBe(0);
		expect(listMessages(db, conversationId)).toEqual([]);
	});

	describe("under a streaming message", () => {
		function startReply() {
			const result = post({
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			});
			const assistantId = result.generation?.assistantMessageId ?? "";
			return { assistantId };
		}

		function expectParentStreaming(fn: () => unknown) {
			let error: unknown;
			try {
				fn();
			} catch (e) {
				error = e;
			}
			expect(error).toBeInstanceOf(GenerationRequestError);
			expect(error).toMatchObject({ code: "parent_streaming" });
		}

		it("rejects a message, a generation and both", async () => {
			const { assistantId } = startReply();
			await llm.next();
			const messages = listMessages(db, conversationId).length;
			const generations = generationCount();
			for (const input of [
				{ message: { role: "user" as const, content: text("x") } },
				{ generate: {} },
				{
					message: { role: "user" as const, content: text("x") },
					generate: {},
				},
			]) {
				expectParentStreaming(() => post({ parentId: assistantId, ...input }));
			}
			expect(listMessages(db, conversationId)).toHaveLength(messages);
			expect(generationCount()).toBe(generations);
			expect(llm.streams).toHaveLength(1);
		});
	});
});
