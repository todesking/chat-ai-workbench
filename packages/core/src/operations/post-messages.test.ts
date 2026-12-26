import type { Config } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { putBlob } from "../db/blobs.ts";
import { createConversation, getConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import { getGeneration } from "../db/generations.ts";
import { getMessage, listMessages } from "../db/messages.ts";
import { generations } from "../db/schema.ts";
import { GenerationRequestError } from "../generation/errors.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import {
	type MockLlm,
	mockLlm,
	testProviders,
	withStatus,
} from "../generation/test-helpers.ts";
import type { Conversations } from "./conversations.ts";
import type { PostMessagesInput } from "./prepare-messages.ts";
import { runnerWithOperations } from "./test-helpers.ts";

const config: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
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

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let clock: number;
let conversationId: string;

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function post(input: Omit<PostMessagesInput, "conversationId">) {
	return conversations.postMessages({ conversationId, ...input });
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
	db = openMemoryDatabase();
	llm = mockLlm();
	clock = 1000;
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		now: () => ++clock,
		logger: { warn: () => {} },
	}));
	// Titled so that no title generation starts.
	conversationId = createConversation(db, { title: "Chat", now: 1 }).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

describe("Conversations.postMessages", () => {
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
					name: "MessageError",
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
			conversations.postMessages({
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
