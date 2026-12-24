import {
	createConversation,
	createProject,
	getConversation,
	markConversationSeen,
	softDeleteConversation,
} from "@caw/core";
import {
	addMessage,
	createGeneration,
	updateGeneration,
} from "@caw/core/testing";
import {
	ConversationDetailSchema,
	ConversationPageSchema,
	ConversationSchema,
	EffectiveSettingsSchema,
	GenerationSchema,
	PostMessagesResultSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	parseSse,
	type TestContext,
} from "../test-helpers.ts";

let t: TestContext;

beforeEach(() => {
	t = createTestContext();
});

afterEach(async () => {
	await t.close();
});

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe("GET /api/conversations", () => {
	it("pages through conversations by activity and hides deleted ones", async () => {
		const [c1, c2, c3] = [1, 2, 3].map(
			(now) => createConversation(t.db, { title: `c${now}`, now }).id,
		);
		await t.json("DELETE", `/api/conversations/${c2}`);

		const page1 = await expectJson(
			t.request("/api/conversations?limit=1"),
			200,
			ConversationPageSchema,
		);
		expect(page1.items).toEqual([
			{
				id: c3,
				title: "c3",
				createdAt: 3,
				updatedAt: 3,
				deletedAt: null,
				projectId: null,
				source: null,
				running: false,
				unseenResult: null,
			},
		]);
		expect(page1.nextCursor).toEqual(expect.any(String));

		const page2 = await expectJson(
			t.request(`/api/conversations?limit=1&cursor=${page1.nextCursor}`),
			200,
			ConversationPageSchema,
		);
		expect(ids(page2.items)).toEqual([c1]);
		expect(page2.nextCursor).toBeNull();

		const all = await expectJson(
			t.request("/api/conversations?state=all"),
			200,
			ConversationPageSchema,
		);
		expect(ids(all.items)).toEqual([c3, c2, c1]);
		expect(all.items[1]?.deletedAt).toEqual(expect.any(Number));

		const active = await expectJson(
			t.request("/api/conversations?state=active"),
			200,
			ConversationPageSchema,
		);
		expect(ids(active.items)).toEqual([c3, c1]);
	});

	it("lists only deleted conversations by deletion time for state=deleted", async () => {
		const create = (now: number) =>
			createConversation(t.db, { title: `c${now}`, now }).id;
		const c1 = create(1);
		const c2 = create(2);
		const c3 = create(3);
		softDeleteConversation(t.db, c3, 100);
		softDeleteConversation(t.db, c1, 200);

		const page1 = await expectJson(
			t.request("/api/conversations?state=deleted&limit=1"),
			200,
			ConversationPageSchema,
		);
		expect(page1.items).toEqual([
			{
				id: c1,
				title: "c1",
				createdAt: 1,
				updatedAt: 1,
				deletedAt: 200,
				projectId: null,
				source: null,
				running: false,
				unseenResult: null,
			},
		]);
		expect(page1.nextCursor).toEqual(expect.any(String));

		const page2 = await expectJson(
			t.request(
				`/api/conversations?state=deleted&limit=1&cursor=${page1.nextCursor}`,
			),
			200,
			ConversationPageSchema,
		);
		expect(ids(page2.items)).toEqual([c3]);
		expect(page2.nextCursor).toBeNull();

		const whole = await expectJson(
			t.request("/api/conversations?state=deleted"),
			200,
			ConversationPageSchema,
		);
		expect(ids(whole.items)).toEqual([c1, c3]);
		expect(ids(whole.items)).not.toContain(c2);
	});

	it("accepts a cursor only with the state it was returned for", async () => {
		for (const now of [1, 2, 3, 4]) {
			const { id } = createConversation(t.db, { now });
			if (now % 2 === 0) softDeleteConversation(t.db, id, now * 100);
		}
		const list = (query: string) => t.request(`/api/conversations?${query}`);
		const states = ["active", "deleted", "all"];
		for (const state of states) {
			const all = await expectJson(
				list(`state=${state}`),
				200,
				ConversationPageSchema,
			);
			const { items, nextCursor } = await expectJson(
				list(`state=${state}&limit=1`),
				200,
				ConversationPageSchema,
			);
			const rest = await expectJson(
				list(`state=${state}&limit=50&cursor=${nextCursor}`),
				200,
				ConversationPageSchema,
			);
			expect([...ids(items), ...ids(rest.items)]).toEqual(ids(all.items));
			for (const other of states.filter((s) => s !== state)) {
				await expectError(
					list(`state=${other}&cursor=${nextCursor}`),
					400,
					"invalid_cursor",
				);
			}
			// Leaving the state out means the same as "active".
			const defaulted = await list(`cursor=${nextCursor}`);
			expect(defaulted.status).toBe(state === "active" ? 200 : 400);
		}
	});

	it("reports running reply generations and unseen results", async () => {
		const running = createConversation(t.db, { title: "running", now: 1 }).id;
		const finished = createConversation(t.db, { title: "done", now: 2 }).id;
		await t.json("POST", `/api/conversations/${running}/messages`, {
			parentId: null,
			message: { role: "user", content: text("hi") },
			generate: {},
		});
		await t.nextStream();
		markConversationSeen(t.db, finished, 100);
		const generation = createGeneration(t.db, {
			conversationId: finished,
			purpose: "reply",
			settings: { provider: "mock", model: "model-1" },
			providerSnapshot: { type: "openai-compatible" },
			inputMessageIds: [],
			now: 150,
		});
		updateGeneration(t.db, generation.id, {
			status: "error",
			finishedAt: 200,
		});

		const page = await expectJson(
			t.request("/api/conversations"),
			200,
			ConversationPageSchema,
		);
		expect(
			page.items.map(({ id, running, unseenResult }) => ({
				id,
				running,
				unseenResult,
			})),
		).toEqual([
			{ id: running, running: true, unseenResult: null },
			{ id: finished, running: false, unseenResult: "error" },
		]);
		const detail = await expectJson(
			t.request(`/api/conversations/${running}`),
			200,
			ConversationDetailSchema,
		);
		expect(detail.running).toBe(true);
	});

	it("rejects invalid query parameters and cursors", async () => {
		const error = await expectError(
			t.request("/api/conversations?limit=0"),
			400,
			"validation_error",
		);
		expect(error.details?.target).toBe("query");
		expect(error.details?.issues?.[0]?.path).toEqual(["limit"]);

		await expectError(
			t.request("/api/conversations?state=trash"),
			400,
			"validation_error",
		);
		await expectError(
			t.request("/api/conversations?cursor=garbage"),
			400,
			"invalid_cursor",
		);
	});
});

describe("POST /api/conversations", () => {
	it("creates a conversation with or without a body", async () => {
		const empty = await expectJson(
			t.json("POST", "/api/conversations"),
			201,
			ConversationSchema,
		);
		expect(empty).toMatchObject({
			title: null,
			activeLeafId: null,
			defaultSettings: null,
			deletedAt: null,
		});

		const created = await expectJson(
			t.json("POST", "/api/conversations", {
				title: "Hello",
				defaultSettings: { provider: "mock", model: "m2" },
			}),
			201,
			ConversationSchema,
		);
		expect(created).toMatchObject({
			title: "Hello",
			defaultSettings: { provider: "mock", model: "m2" },
		});
		const fetched = await expectJson(
			t.request(`/api/conversations/${created.id}`),
			200,
			ConversationDetailSchema,
		);
		expect(fetched.title).toBe("Hello");
	});

	it("puts the conversation in a project and moves it", async () => {
		const project = createProject(t.db, { name: "p" });
		const created = await expectJson(
			t.json("POST", "/api/conversations", { projectId: project.id }),
			201,
			ConversationSchema,
		);
		expect(created.projectId).toBe(project.id);

		await expectError(
			t.json("POST", "/api/conversations", { projectId: "missing" }),
			400,
			"invalid_reference",
		);
		await expectError(
			t.json("PATCH", `/api/conversations/${created.id}`, {
				projectId: "missing",
			}),
			400,
			"invalid_reference",
		);
		const moved = await expectJson(
			t.json("PATCH", `/api/conversations/${created.id}`, { projectId: null }),
			200,
			ConversationSchema,
		);
		expect(moved.projectId).toBeNull();
	});

	it("rejects invalid bodies with the unified error format", async () => {
		const res = await t.json("POST", "/api/conversations", {
			defaultSettings: { provider: "" },
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: {
				code: "validation_error",
				message: expect.any(String),
				details: { target: "json", issues: expect.any(Array) },
			},
		});

		await expectError(
			t.json("POST", "/api/conversations", { titel: "typo" }),
			400,
			"validation_error",
		);
		await expectError(
			t.request("/api/conversations", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{",
			}),
			400,
			"bad_request",
		);
		await expectError(
			t.request("/api/conversations", {
				method: "POST",
				headers: { "content-type": "text/plain" },
				body: "hello",
			}),
			415,
			"unsupported_media_type",
		);
	});
});

describe("GET /api/conversations/:id", () => {
	it("returns metadata and a flat message list with generation summaries", async () => {
		const { id } = await expectJson(
			t.json("POST", "/api/conversations"),
			201,
			ConversationSchema,
		);
		const posted = await expectJson(
			t.json("POST", `/api/conversations/${id}/messages`, {
				parentId: null,
				message: { role: "user", content: text("hi") },
				generate: {},
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await t.nextStream();
		stream.text("hello");
		stream.finish("stop", { inputTokens: 3, outputTokens: 4 });
		await t.runner.idle();

		const body = await expectJson(
			t.request(`/api/conversations/${id}`),
			200,
			ConversationDetailSchema,
		);
		expect(body.id).toBe(id);
		expect(body.title).toBe("Generated title");
		expect(body.messages).toHaveLength(2);
		expect(body.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
		const [user, assistant] = body.messages;
		expect(user).toMatchObject({
			conversationId: id,
			role: "user",
			parentId: null,
			content: text("hi"),
			generation: null,
		});
		expect(assistant).toMatchObject({
			role: "assistant",
			parentId: user?.id,
			content: text("hello"),
			generation: {
				id: posted.generation?.id,
				provider: "mock",
				model: "model-1",
				status: "complete",
				usage: { inputTokens: 3, outputTokens: 4 },
				finishReason: "stop",
				error: null,
			},
		});
		expect(body.activeLeafId).toBe(assistant?.id);
	});

	it("includes the provider error of failed generations", async () => {
		const id = createConversation(t.db, { title: "t" }).id;
		await t.json("POST", `/api/conversations/${id}/messages`, {
			parentId: null,
			message: { role: "user", content: text("hi") },
			generate: {},
		});
		const stream = await t.nextStream();
		stream.fail({
			code: "rate_limited",
			message: "Too many requests",
			status: 429,
			details: { error: { type: "rate_limit" } },
			retryable: false,
		});
		await t.runner.idle();
		const body = await expectJson(
			t.request(`/api/conversations/${id}`),
			200,
			ConversationDetailSchema,
		);
		const assistant = body.messages.find((m) => m.role === "assistant");
		expect(assistant?.generation?.status).toBe("error");
		expect(assistant?.generation?.error).toEqual({
			code: "rate_limited",
			message: "Too many requests",
			status: 429,
			details: { error: { type: "rate_limit" } },
		});
	});

	it("returns 404 for unknown conversations", async () => {
		const res = await t.request("/api/conversations/missing");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			error: { code: "not_found", message: "conversation missing not found" },
		});
	});
});

describe("PATCH /api/conversations/:id", () => {
	it("updates the title, default settings and active leaf", async () => {
		const id = createConversation(t.db).id;
		const message = addMessage(t.db, {
			conversationId: id,
			parentId: null,
			role: "user",
			content: text("hi"),
		});
		const updated = await expectJson(
			t.json("PATCH", `/api/conversations/${id}`, {
				title: "Renamed",
				defaultSettings: { provider: "mock", model: "m3" },
				activeLeafId: message.id,
			}),
			200,
			ConversationSchema,
		);
		expect(updated).toMatchObject({
			title: "Renamed",
			defaultSettings: { provider: "mock", model: "m3" },
			activeLeafId: message.id,
		});

		const cleared = await expectJson(
			t.json("PATCH", `/api/conversations/${id}`, {
				title: null,
				defaultSettings: null,
			}),
			200,
			ConversationSchema,
		);
		expect(cleared).toMatchObject({
			title: null,
			defaultSettings: null,
			activeLeafId: message.id,
		});
	});

	it("rejects an active leaf that is not a message of the conversation", async () => {
		const id = createConversation(t.db).id;
		const other = createConversation(t.db).id;
		const foreign = addMessage(t.db, {
			conversationId: other,
			parentId: null,
			role: "user",
			content: text("hi"),
		});
		await expectError(
			t.json("PATCH", `/api/conversations/${id}`, { activeLeafId: foreign.id }),
			400,
			"invalid_reference",
		);
		await expectError(
			t.json("PATCH", `/api/conversations/${id}`, { activeLeafId: "missing" }),
			400,
			"invalid_reference",
		);
	});

	it("rejects an active leaf inside an aside", async () => {
		const id = createConversation(t.db).id;
		const user = addMessage(t.db, {
			conversationId: id,
			parentId: null,
			role: "user",
			content: text("hi"),
		});
		const reply = addMessage(t.db, {
			conversationId: id,
			parentId: user.id,
			role: "assistant",
			content: text("hello"),
		});
		const root = addMessage(t.db, {
			conversationId: id,
			parentId: reply.id,
			role: "user",
			content: text("more"),
			aside: { quote: "hello" },
		});
		await expectError(
			t.json("PATCH", `/api/conversations/${id}`, { activeLeafId: root.id }),
			400,
			"invalid_aside",
		);
	});

	it("validates the body and returns 404 for unknown conversations", async () => {
		const id = createConversation(t.db).id;
		await expectError(
			t.json("PATCH", `/api/conversations/${id}`, { title: 42 }),
			400,
			"validation_error",
		);
		await expectError(
			t.json("PATCH", "/api/conversations/missing", { title: "x" }),
			404,
			"not_found",
		);
	});
});

describe("DELETE /api/conversations/:id and restore", () => {
	it("soft-deletes and restores", async () => {
		const id = createConversation(t.db).id;
		const deleted = await expectJson(
			t.json("DELETE", `/api/conversations/${id}`),
			200,
			ConversationSchema,
		);
		expect(deleted.deletedAt).toEqual(expect.any(Number));
		const list = await expectJson(
			t.request("/api/conversations"),
			200,
			ConversationPageSchema,
		);
		expect(list.items).toEqual([]);
		// Deleted conversations stay readable (for the trash view).
		await expectJson(
			t.request(`/api/conversations/${id}`),
			200,
			ConversationDetailSchema,
		);

		const restored = await expectJson(
			t.json("POST", `/api/conversations/${id}/restore`),
			200,
			ConversationSchema,
		);
		expect(restored.deletedAt).toBeNull();
		const after = await expectJson(
			t.request("/api/conversations"),
			200,
			ConversationPageSchema,
		);
		expect(ids(after.items)).toEqual([id]);
	});

	it("returns 404 for unknown conversations", async () => {
		await expectError(
			t.json("DELETE", "/api/conversations/missing"),
			404,
			"not_found",
		);
		await expectError(
			t.json("POST", "/api/conversations/missing/restore"),
			404,
			"not_found",
		);
	});
});

describe("POST /api/conversations/:id/purge", () => {
	it("deletes a conversation in the trash for good", async () => {
		const id = createConversation(t.db, { title: "Purged" }).id;
		const kept = createConversation(t.db, { title: "Kept" }).id;
		const posted = await expectJson(
			t.json("POST", `/api/conversations/${id}/messages`, {
				parentId: null,
				message: { role: "user", content: text("Q") },
				generate: {},
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await t.nextStream();
		stream.text("Partial");
		softDeleteConversation(t.db, id);
		const events: unknown[] = [];
		const unsubscribe = t.events.subscribe({
			onEvent: (event) => events.push(event),
			onEnd() {},
		});

		const response = await t.json("POST", `/api/conversations/${id}/purge`);

		unsubscribe();
		expect(response.status).toBe(204);
		expect(stream.closed).toBe(true);
		await expectError(t.request(`/api/conversations/${id}`), 404, "not_found");
		await expectError(
			t.request(`/api/generations/${posted.generation?.id}`),
			404,
			"not_found",
		);
		expect(getConversation(t.db, kept)).toBeDefined();
		expect(events).toContainEqual({ type: "conversation", id, detail: true });
	});

	it("returns 409 out of the trash and 404 for unknown conversations", async () => {
		const id = createConversation(t.db).id;
		await expectError(
			t.json("POST", `/api/conversations/${id}/purge`),
			409,
			"not_deleted",
		);
		expect(getConversation(t.db, id)).toBeDefined();
		await expectError(
			t.json("POST", "/api/conversations/missing/purge"),
			404,
			"not_found",
		);
	});
});

describe("POST /api/conversations/:id/seen", () => {
	it("records the time without changing updatedAt", async () => {
		const id = createConversation(t.db, { title: "t", now: 1 }).id;
		markConversationSeen(t.db, id, 100);
		const generation = createGeneration(t.db, {
			conversationId: id,
			purpose: "reply",
			settings: { provider: "mock", model: "model-1" },
			providerSnapshot: { type: "openai-compatible" },
			inputMessageIds: [],
			now: 150,
		});
		updateGeneration(t.db, generation.id, {
			status: "complete",
			finishedAt: 200,
		});
		const before = await expectJson(
			t.request("/api/conversations"),
			200,
			ConversationPageSchema,
		);
		expect(before.items[0]?.unseenResult).toBe("complete");

		const res = await t.json("POST", `/api/conversations/${id}/seen`);
		expect(res.status).toBe(204);
		expect(await res.text()).toBe("");
		const conversation = getConversation(t.db, id);
		expect(conversation?.seenAt).toBeGreaterThan(200);
		expect(conversation?.updatedAt).toBe(1);
		const after = await expectJson(
			t.request("/api/conversations"),
			200,
			ConversationPageSchema,
		);
		expect(after.items[0]).toMatchObject({ updatedAt: 1, unseenResult: null });
	});

	it("returns 404 for missing and deleted conversations", async () => {
		await expectError(
			t.json("POST", "/api/conversations/missing/seen"),
			404,
			"not_found",
		);
		const id = createConversation(t.db).id;
		softDeleteConversation(t.db, id);
		await expectError(
			t.json("POST", `/api/conversations/${id}/seen`),
			404,
			"not_found",
		);
		expect(getConversation(t.db, id)?.seenAt).toBeNull();
	});
});

describe("GET /api/conversations/:id/effective-settings", () => {
	it("resolves settings at a given parent and the root", async () => {
		const id = createConversation(t.db, { title: "t" }).id;
		const url = `/api/conversations/${id}/effective-settings`;
		const initial = await expectJson(
			t.request(`${url}?parentId=`),
			200,
			EffectiveSettingsSchema,
		);
		expect(initial).toEqual({
			settings: {
				provider: "mock",
				model: "model-1",
				system: "Be brief",
				presetId: "preset-1",
			},
			source: { type: "preset", presetId: "preset-1" },
		});

		const posted = await expectJson(
			t.json("POST", `/api/conversations/${id}/messages`, {
				parentId: null,
				message: { role: "user", content: text("hi") },
				generate: { patch: { model: "model-2" } },
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await t.nextStream();
		stream.text("ok");
		stream.finish();
		await t.runner.idle();
		const [user, assistant] = posted.messages;

		const atReply = await expectJson(
			t.request(`${url}?parentId=${assistant?.id}`),
			200,
			EffectiveSettingsSchema,
		);
		expect(atReply.settings.model).toBe("model-2");
		expect(atReply.source).toEqual({
			type: "generation",
			generationId: posted.generation?.id,
			messageId: assistant?.id,
		});

		const atUser = await expectJson(
			t.request(`${url}?parentId=${user?.id}`),
			200,
			EffectiveSettingsSchema,
		);
		expect(atUser.source.type).toBe("preset");

		const atRoot = await expectJson(
			t.request(`${url}?parentId=`),
			200,
			EffectiveSettingsSchema,
		);
		expect(atRoot.source.type).toBe("preset");
	});

	it("reports unknown conversations, foreign parents and missing settings", async () => {
		await expectError(
			t.request("/api/conversations/missing/effective-settings?parentId="),
			404,
			"not_found",
		);
		const id = createConversation(t.db).id;
		const unspecified = await expectError(
			t.request(`/api/conversations/${id}/effective-settings`),
			400,
			"validation_error",
		);
		expect(unspecified.details?.issues?.[0]?.path).toEqual(["parentId"]);
		await expectError(
			t.request(`/api/conversations/${id}/effective-settings?parentId=missing`),
			400,
			"invalid_reference",
		);

		await t.close();
		const { defaultPresetId: _, ...config } = t.config;
		t = createTestContext({ config });
		const bare = createConversation(t.db).id;
		await expectError(
			t.request(`/api/conversations/${bare}/effective-settings?parentId=`),
			409,
			"settings_not_configured",
		);
	});
});

describe("POST /api/conversations/:id/title-generations", () => {
	async function titledConversation() {
		const id = createConversation(t.db, { title: "Old title" }).id;
		const user = addMessage(t.db, {
			conversationId: id,
			parentId: null,
			role: "user",
			content: text("Question"),
		});
		await t.json("PATCH", `/api/conversations/${id}`, {
			activeLeafId: user.id,
		});
		return { id, userId: user.id };
	}

	it("starts a title generation that replaces the title", async () => {
		const { id, userId } = await titledConversation();
		const generation = await expectJson(
			t.request(`/api/conversations/${id}/title-generations`, {
				method: "POST",
			}),
			202,
			GenerationSchema,
		);
		expect(generation).toMatchObject({
			conversationId: id,
			purpose: "title",
			status: "running",
			provider: "mock",
			model: "model-1",
			inputMessageIds: [userId],
			messageId: null,
			previousGenerationId: null,
			error: null,
			finishedAt: null,
			output: null,
			llmCalls: [],
			toolRuns: [],
		});
		const events = await t.request(`/api/generations/${generation.id}/events`);
		expect(
			parseSse(await events.text())
				.map((event) => event.event)
				.at(-1),
		).toBe("finished");
		const conversation = await expectJson(
			t.request(`/api/conversations/${id}`),
			200,
			ConversationDetailSchema,
		);
		expect(conversation.title).toBe("Generated title");
	});

	it("reports missing, deleted and empty conversations", async () => {
		await expectError(
			t.request("/api/conversations/missing/title-generations", {
				method: "POST",
			}),
			404,
			"not_found",
		);
		const { id } = await titledConversation();
		softDeleteConversation(t.db, id);
		await expectError(
			t.request(`/api/conversations/${id}/title-generations`, {
				method: "POST",
			}),
			404,
			"not_found",
		);
		const empty = createConversation(t.db).id;
		await expectError(
			t.request(`/api/conversations/${empty}/title-generations`, {
				method: "POST",
			}),
			400,
			"empty_conversation",
		);
	});

	it("conflicts with a streaming leaf and a running title generation", async () => {
		await t.close();
		t = createTestContext({ answerTitles: false });
		const { id, userId } = await titledConversation();
		const url = `/api/conversations/${id}/title-generations`;
		await expectJson(t.request(url, { method: "POST" }), 202, GenerationSchema);
		await expectError(
			t.request(url, { method: "POST" }),
			409,
			"title_generation_running",
		);
		const titleStream = await t.llm.next();
		titleStream.text("Done");
		titleStream.finish();
		await t.runner.idle();

		await t.json("POST", `/api/conversations/${id}/messages`, {
			parentId: userId,
			generate: {},
		});
		const reply = await t.nextStream();
		await expectError(
			t.request(url, { method: "POST" }),
			409,
			"parent_streaming",
		);
		reply.text("Answer");
		reply.finish();
		await t.runner.idle();
	});

	it("refuses while shutting down", async () => {
		const { id } = await titledConversation();
		await t.runner.close();
		await expectError(
			t.request(`/api/conversations/${id}/title-generations`, {
				method: "POST",
			}),
			503,
			"shutting_down",
		);
	});
});
