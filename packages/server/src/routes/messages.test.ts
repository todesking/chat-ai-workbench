import { listMessages } from "@caw/core";
import {
	createConversation,
	getConversation,
	getGeneration,
} from "@caw/core/testing";
import {
	ConversationDetailSchema,
	EffectiveSettingsSchema,
	PostMessagesResultSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	type TestContext,
} from "../test-helpers.ts";

let t: TestContext;
let conversationId: string;

beforeEach(() => {
	t = createTestContext();
	conversationId = createConversation(t.db, { title: "Chat" }).id;
});

afterEach(async () => {
	await t.close();
});

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function post(body: unknown, id = conversationId) {
	return t.json("POST", `/api/conversations/${id}/messages`, body);
}

async function postOk(body: unknown) {
	return expectJson(post(body), 201, PostMessagesResultSchema);
}

async function reply(content: string) {
	const stream = await t.nextStream();
	stream.text(content);
	stream.finish();
	await t.runner.idle();
}

function activeLeaf() {
	return getConversation(t.db, conversationId)?.activeLeafId;
}

// Sends a user message under `parentId` and lets the reply complete.
async function exchange(parentId: string | null, userText: string) {
	const result = await postOk({
		parentId,
		message: { role: "user", content: text(userText) },
		generate: {},
	});
	await reply(`re: ${userText}`);
	const [user, assistant] = result.messages;
	if (!user || !assistant || !result.generation) throw new Error("no reply");
	return { user, assistant, generation: result.generation };
}

describe("POST /api/conversations/:id/messages", () => {
	it("sends a message under the given parent and starts a generation", async () => {
		const result = await postOk({
			parentId: null,
			message: { role: "user", content: text("hi") },
			generate: {},
		});
		const [user, assistant] = result.messages;
		expect(result.messages).toHaveLength(2);
		expect(user).toMatchObject({
			role: "user",
			parentId: null,
			content: text("hi"),
			generation: null,
		});
		expect(assistant).toMatchObject({
			role: "assistant",
			parentId: user?.id,
			content: [],
			generation: {
				id: result.generation?.id,
				provider: "mock",
				model: "model-1",
				status: "running",
				usage: null,
			},
		});
		expect(result.generation).toMatchObject({
			conversationId,
			purpose: "reply",
			status: "running",
			settings: { provider: "mock", model: "model-1", system: "Be brief" },
			inputMessageIds: [user?.id],
			messageId: assistant?.id,
			previousGenerationId: null,
			previousVersionGenerationId: null,
			output: null,
		});
		expect(activeLeaf()).toBe(assistant?.id);

		await reply("hello");
		const next = await exchange(assistant?.id ?? null, "again");
		expect(next.user.parentId).toBe(assistant?.id);
	});

	it("edits a user message by adding a sibling under the original parent", async () => {
		const first = await exchange(null, "one");
		const second = await exchange(first.assistant.id, "two");

		const edited = await postOk({
			parentId: second.user.parentId,
			message: { role: "user", content: text("two, edited") },
			generate: {},
		});
		await reply("edited reply");
		expect(edited.messages[0]?.parentId).toBe(first.assistant.id);
		expect(activeLeaf()).toBe(edited.generation?.messageId);

		// Editing the first message makes a new root.
		const root = await postOk({
			parentId: null,
			message: { role: "user", content: text("one, edited") },
			generate: {},
		});
		await reply("new root reply");
		expect(root.messages[0]?.parentId).toBeNull();

		const detail = await expectJson(
			t.request(`/api/conversations/${conversationId}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.messages.filter((m) => m.parentId === null)).toHaveLength(2);
		expect(
			detail.messages.filter((m) => m.parentId === first.assistant.id),
		).toHaveLength(2);
	});

	it("regenerates under a user message, optionally with changed settings", async () => {
		const { user, assistant } = await exchange(null, "hi");

		const regenerated = await postOk({
			parentId: user.id,
			generate: { patch: { model: "model-2", params: { temperature: 0 } } },
		});
		expect(regenerated.messages).toHaveLength(1);
		const [sibling] = regenerated.messages;
		expect(sibling).toMatchObject({
			role: "assistant",
			parentId: user.id,
			generation: { id: regenerated.generation?.id, status: "running" },
		});
		expect(regenerated.generation).toMatchObject({
			messageId: sibling?.id,
			settings: { model: "model-2" },
		});
		expect(sibling?.id).not.toBe(assistant.id);
		const generationId = regenerated.generation?.id ?? "";
		expect(getGeneration(t.db, generationId)?.settings).toMatchObject({
			model: "model-2",
			params: { temperature: 0 },
		});
		expect(activeLeaf()).toBe(sibling?.id);
		await reply("again");
	});

	describe("sources", () => {
		const cited = "Rust is fast. \ue200cite\ue202turn0search0\ue202L1-L2\ue201";
		const source = (sourceId: string, extra: object = {}) => ({
			type: "source",
			sourceId,
			url: `https://example.com/${sourceId}`,
			...extra,
		});

		it("adds an assistant message with sources and gives them back", async () => {
			const user = await postOk({
				parentId: null,
				message: { role: "user", content: text("Is Rust fast?") },
			});
			const content = [
				{ type: "text", text: cited },
				source("turn0search0", {
					title: "Rust",
					snippet: "Fast",
					attribution: "Example",
					publishedAt: 1_700_000_000_000,
				}),
				source("turn0search1", { url: undefined, title: "No URL" }),
			];
			const result = await postOk({
				parentId: user.messages[0]?.id,
				message: { role: "assistant", content },
			});
			const expected = JSON.parse(JSON.stringify(content));
			expect(result.messages[0]?.content).toEqual(expected);
			const detail = await expectJson(
				t.request(`/api/conversations/${conversationId}`),
				200,
				ConversationDetailSchema,
			);
			expect(detail.messages[1]?.content).toEqual(expected);
		});

		it("rejects invalid sources", async () => {
			const user = await postOk({
				parentId: null,
				message: { role: "user", content: text("Q") },
			});
			const parentId = user.messages[0]?.id;
			const assistantWith = (...sources: object[]) =>
				post({
					parentId,
					message: {
						role: "assistant",
						content: [{ type: "text", text: cited }, ...sources],
					},
				});
			await expectError(
				assistantWith(source("turn 0")),
				400,
				"validation_error",
			);
			await expectError(
				assistantWith({ type: "source", sourceId: "a" }),
				400,
				"validation_error",
			);
			await expectError(
				assistantWith(source("a"), source("b"), source("a")),
				400,
				"invalid_sources",
			);
			await expectError(
				post({
					parentId,
					message: { role: "user", content: [...text("x"), source("a")] },
				}),
				400,
				"invalid_sources",
			);
			expect(listMessages(t.db, conversationId)).toHaveLength(1);
		});
	});

	describe("settings of a generation", () => {
		const effective = {
			provider: "mock",
			model: "model-1",
			system: "Be brief",
			presetId: "preset-1",
		};

		// Sends a message with `generate`, completes the reply and returns the
		// settings snapshot of its generation.
		async function generated(
			generate: unknown,
			parentId: string | null = null,
		) {
			const result = await postOk({
				parentId,
				message: { role: "user", content: text("hi") },
				generate,
			});
			await reply("ok");
			const { id = "", messageId } = result.generation ?? {};
			const settings = getGeneration(t.db, id)?.settings;
			expect(result.generation?.settings).toEqual(settings);
			return { id, replyId: messageId ?? null, settings };
		}

		it("starts from the position by default", async () => {
			const first = await generated({
				patch: { model: "model-2", system: null },
			});
			const changed = {
				provider: "mock",
				model: "model-2",
				presetId: "preset-1",
			};
			expect(first.settings).toEqual(changed);

			const base = { type: "position" };
			for (const generate of [{}, { base }]) {
				expect((await generated(generate)).settings).toEqual(effective);
				expect((await generated(generate, first.replyId)).settings).toEqual(
					changed,
				);
			}
			expect(
				(
					await generated(
						{ base, patch: { params: { temperature: 0 } } },
						first.replyId,
					)
				).settings,
			).toEqual({ ...changed, params: { temperature: 0 } });
		});

		it("starts from the snapshot of a generation", async () => {
			const { id, replyId } = await generated({ patch: { model: "model-2" } });
			const other = await generated(
				{ patch: { model: "model-3", params: { temperature: 0 } } },
				replyId,
			);
			const base = { type: "generation", generationId: id };
			expect((await generated({ base }, other.replyId)).settings).toEqual({
				...effective,
				model: "model-2",
			});
			expect(
				(
					await generated(
						{ base, patch: { system: null, maxSteps: 2 } },
						other.replyId,
					)
				).settings,
			).toEqual({
				provider: "mock",
				model: "model-2",
				presetId: "preset-1",
				maxSteps: 2,
			});
		});

		it("takes prefetchUrls and carries it on like the other settings", async () => {
			const prefetchUrls = { onError: "fail", maxUrls: 2 };
			const first = await generated({ patch: { prefetchUrls } });
			expect(first.settings).toEqual({ ...effective, prefetchUrls });
			const effectiveAtReply = await expectJson(
				t.request(
					`/api/conversations/${conversationId}/effective-settings?parentId=${first.replyId}`,
				),
				200,
				EffectiveSettingsSchema,
			);
			expect(effectiveAtReply.settings.prefetchUrls).toEqual(prefetchUrls);
			const next = await generated(
				{ patch: { prefetchUrls: { onError: "continue", maxUrls: null } } },
				first.replyId,
			);
			expect(next.settings?.prefetchUrls).toEqual({ onError: "continue" });

			const message = { role: "user", content: text("hi") };
			for (const invalid of [
				{ maxUrls: 3 },
				{ onError: "fail", maxUrls: 0 },
				{ onError: "stop" },
			]) {
				const error = await expectError(
					post({
						parentId: null,
						message,
						generate: { patch: { prefetchUrls: invalid } },
					}),
					400,
					"invalid_settings",
				);
				expect(error.details?.issues?.[0]?.path?.[0]).toBe("prefetchUrls");
			}
		});

		it("starts from a generation of another conversation", async () => {
			const { id } = await generated({ patch: { model: "model-2" } });
			conversationId = createConversation(t.db, { title: "Other" }).id;
			const base = { type: "generation", generationId: id };
			expect((await generated({ base })).settings).toEqual({
				...effective,
				model: "model-2",
			});
		});

		it("starts from the current values of a preset", async () => {
			const first = await generated({ patch: { model: "model-2" } });
			const updated = await t.json("PATCH", "/api/presets/preset-1", {
				settings: { provider: "mock", model: "model-4" },
			});
			expect(updated.status).toBe(200);
			const base = { type: "preset", presetId: "preset-1" };
			const current = {
				provider: "mock",
				model: "model-4",
				presetId: "preset-1",
			};
			expect((await generated({ base }, first.replyId)).settings).toEqual(
				current,
			);
			expect(
				(await generated({ base, patch: { system: "New" } }, first.replyId))
					.settings,
			).toEqual({ ...current, system: "New" });
		});

		it("rejects an unknown base and an invalid result", async () => {
			const message = { role: "user", content: text("hi") };
			for (const base of [
				{ type: "generation", generationId: "missing" },
				{ type: "preset", presetId: "missing" },
			]) {
				await expectError(
					post({ parentId: null, message, generate: { base } }),
					400,
					"invalid_reference",
				);
			}
			for (const generate of [
				{ base: { type: "generation" } },
				{ base: { type: "other" } },
				{ settings: { model: "model-2" } },
			]) {
				await expectError(
					post({ parentId: null, message, generate }),
					400,
					"validation_error",
				);
			}
			await expectError(
				post({
					parentId: null,
					message,
					generate: {
						base: { type: "preset", presetId: "preset-1" },
						patch: { model: null },
					},
				}),
				400,
				"invalid_settings",
			);
			expect(listMessages(t.db, conversationId)).toEqual([]);
		});
	});

	it("adds an assistant message manually without generating", async () => {
		const { assistant } = await exchange(null, "hi");
		const user = await postOk({
			parentId: assistant.id,
			message: { role: "user", content: text("no reply needed") },
		});
		expect(user.generation).toBeNull();
		expect(user.messages).toEqual([
			expect.objectContaining({
				role: "user",
				parentId: assistant.id,
				generation: null,
			}),
		]);
		expect(activeLeaf()).toBe(user.messages[0]?.id);

		const manual = await postOk({
			parentId: user.messages[0]?.id,
			message: { role: "assistant", content: text("written by hand") },
		});
		expect(manual.generation).toBeNull();
		expect(manual.messages).toEqual([
			expect.objectContaining({
				role: "assistant",
				content: text("written by hand"),
				generation: null,
			}),
		]);
		expect(activeLeaf()).toBe(manual.messages[0]?.id);
		expect(t.llm.streams.filter((s) => !s.closed)).toHaveLength(0);
	});

	it("starts an aside and returns its mark", async () => {
		const first = await exchange(null, "one");
		const result = await postOk({
			parentId: first.assistant.id,
			message: {
				role: "user",
				content: text("> re: one\n\nMore?"),
				aside: { quote: "re: one" },
			},
			generate: {},
		});
		const [root, asideReply] = result.messages;
		expect(root).toMatchObject({
			parentId: first.assistant.id,
			aside: { quote: "re: one" },
		});
		expect(asideReply?.aside).toBeNull();
		expect(activeLeaf()).toBe(first.assistant.id);
		await reply("detail");

		const detail = await expectJson(
			t.request(`/api/conversations/${conversationId}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.activeLeafId).toBe(first.assistant.id);
		expect(detail.messages.map((m) => m.aside)).toEqual([
			null,
			null,
			{ quote: "re: one" },
			null,
		]);
	});

	it("rejects an invalid aside", async () => {
		const first = await exchange(null, "one");
		const aside = (quote: string) => ({ quote });
		await expectError(
			post({
				parentId: first.user.id,
				message: {
					role: "assistant",
					content: text("x"),
					aside: aside("one"),
				},
			}),
			400,
			"invalid_aside",
		);
		await expectError(
			post({
				parentId: first.user.id,
				message: { role: "user", content: text("x"), aside: aside("one") },
				generate: {},
			}),
			400,
			"invalid_aside",
		);
		await expectError(
			post({
				parentId: null,
				message: { role: "user", content: text("x"), aside: aside("one") },
			}),
			400,
			"invalid_aside",
		);
		for (const quote of ["", "a".repeat(10001)]) {
			await expectError(
				post({
					parentId: first.assistant.id,
					message: { role: "user", content: text("x"), aside: aside(quote) },
				}),
				400,
				"validation_error",
			);
		}

		const streaming = await postOk({
			parentId: first.assistant.id,
			message: { role: "user", content: text("two") },
			generate: {},
		});
		await t.nextStream();
		await expectError(
			post({
				parentId: streaming.generation?.messageId,
				message: { role: "user", content: text("x"), aside: aside("y") },
				generate: {},
			}),
			409,
			"parent_streaming",
		);
		const detail = await expectJson(
			t.request(`/api/conversations/${conversationId}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.messages).toHaveLength(4);
	});

	it("rejects requests that can not be applied", async () => {
		const { assistant } = await exchange(null, "hi");
		await expectError(post({ parentId: null }), 400, "empty_request");
		await expectError(
			post({ parentId: assistant.id, generate: {} }),
			400,
			"invalid_generation_position",
		);
		await expectError(
			post({ parentId: null, generate: {} }),
			400,
			"invalid_generation_position",
		);
		await expectError(
			post({
				parentId: "missing",
				message: { role: "user", content: text("x") },
			}),
			400,
			"invalid_reference",
		);
		await expectError(
			post({
				parentId: null,
				message: {
					role: "user",
					content: [
						{ type: "file", blobHash: "0".repeat(64), mediaType: "image/png" },
						...text("x"),
					],
				},
				generate: {},
			}),
			400,
			"invalid_reference",
		);
		await expectError(
			post({
				parentId: null,
				message: {
					role: "assistant",
					content: [
						{
							type: "tool-result",
							toolCallId: "c1",
							toolName: "web_fetch",
							isError: false,
							output: {},
							body: { blobHash: "0".repeat(64), mediaType: "text/plain" },
						},
					],
				},
			}),
			400,
			"invalid_reference",
		);
		await expectError(
			post(
				{ parentId: null, message: { role: "user", content: text("x") } },
				"missing-conversation",
			),
			404,
			"not_found",
		);
	});

	it("validates the body and the resulting settings", async () => {
		for (const body of [
			{ message: { role: "user", content: text("x") }, generate: {} },
			{ parentId: "", message: { role: "user", content: text("x") } },
		]) {
			const error = await expectError(post(body), 400, "validation_error");
			expect(error.details?.issues).toEqual([
				expect.objectContaining({ path: ["parentId"] }),
			]);
		}
		const invalid = await expectError(
			post({ parentId: null, message: { role: "system", content: text("x") } }),
			400,
			"validation_error",
		);
		expect(invalid.details?.issues?.[0]?.path).toEqual(["message", "role"]);
		await expectError(
			post({
				parentId: null,
				message: { role: "user", content: [{ type: "image" }] },
			}),
			400,
			"validation_error",
		);
		await expectError(
			post({ parentId: null, generate: {}, extra: true }),
			400,
			"validation_error",
		);
		await expectError(
			t.request(`/api/conversations/${conversationId}/messages`, {
				method: "POST",
			}),
			400,
			"validation_error",
		);

		const settings = await expectError(
			post({
				parentId: null,
				message: { role: "user", content: text("x") },
				generate: { patch: { model: "" } },
			}),
			400,
			"invalid_settings",
		);
		expect(settings.details?.issues?.[0]?.path).toEqual(["model"]);
		await expectError(
			post({
				parentId: null,
				message: { role: "user", content: text("x") },
				generate: { patch: { provider: "unknown" } },
			}),
			409,
			"provider_not_found",
		);
		// Failed requests create nothing.
		const detail = await expectJson(
			t.request(`/api/conversations/${conversationId}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.messages).toEqual([]);
	});

	it("rejects generations while the server is shutting down", async () => {
		await t.runner.close();
		await expectError(
			post({
				parentId: null,
				message: { role: "user", content: text("x") },
				generate: {},
			}),
			503,
			"shutting_down",
		);
		expect(t.llm.streams).toEqual([]);
		expect(activeLeaf()).toBeNull();
	});

	it("rejects additions under a streaming message", async () => {
		const result = await postOk({
			parentId: null,
			message: { role: "user", content: text("x") },
			generate: {},
		});
		const assistantId = result.generation?.messageId;
		await t.nextStream();
		for (const body of [
			{ parentId: assistantId, message: { role: "user", content: text("y") } },
			{ parentId: assistantId, generate: {} },
			{
				parentId: assistantId,
				message: { role: "user", content: text("y") },
				generate: {},
			},
		]) {
			await expectError(post(body), 409, "parent_streaming");
		}
		const detail = await expectJson(
			t.request(`/api/conversations/${conversationId}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.messages).toHaveLength(2);
	});
});
