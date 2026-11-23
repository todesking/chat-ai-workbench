import {
	addMessage,
	createConversation,
	createGeneration,
	getMessage,
} from "@caw/core";
import { settle } from "@caw/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AbortResultSchema,
	GenerationRawSchema,
	GenerationSchema,
	PostMessagesResultSchema,
} from "../schemas.ts";
import {
	createTestContext,
	expectError,
	expectJson,
	parseSse,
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

async function send(userText = "hi") {
	const result = await expectJson(
		t.json("POST", `/api/conversations/${conversationId}/messages`, {
			message: { role: "user", content: text(userText) },
			generate: {},
		}),
		201,
		PostMessagesResultSchema,
	);
	const stream = await t.nextStream();
	const [user, assistant] = result.messages;
	if (!user || !assistant || !result.generation) throw new Error("no reply");
	return { user, assistant, generationId: result.generation.id, stream };
}

function subscribe(generationId: string, lastEventId?: string) {
	return t.request(`/api/generations/${generationId}/events`, {
		headers: lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId },
	});
}

async function readEvents(response: Response | Promise<Response>) {
	const res = await response;
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
	return parseSse(await res.text()).map((event) => ({
		...event,
		json: JSON.parse(event.data),
	}));
}

describe("GET /api/generations/:id", () => {
	it("returns the snapshot of a finished generation", async () => {
		const { user, assistant, generationId, stream } = await send();
		stream.text("hello");
		stream.finish("stop", { inputTokens: 5, outputTokens: 6 });
		await t.runner.idle();

		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation).toMatchObject({
			id: generationId,
			conversationId,
			purpose: "reply",
			presetId: "preset-1",
			provider: "mock",
			model: "model-1",
			settings: { provider: "mock", model: "model-1", system: "Be brief" },
			providerSnapshot: {
				type: "openai-compatible",
				baseURL: "http://llm.test/v1",
			},
			inputMessageIds: [user.id],
			status: "complete",
			usage: { inputTokens: 5, outputTokens: 6 },
			finishReason: "stop",
			error: null,
			attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
			finishedAt: expect.any(Number),
			messageId: assistant.id,
		});
	});

	it("returns 404 for unknown generations", async () => {
		await expectError(t.request("/api/generations/missing"), 404, "not_found");
		await expectError(
			t.request("/api/generations/missing/raw"),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/generations/missing/events"),
			404,
			"not_found",
		);
		await expectError(
			t.json("POST", "/api/generations/missing/abort"),
			404,
			"not_found",
		);
	});
});

describe("GET /api/generations/:id/raw", () => {
	it("returns the request body and response chunks", async () => {
		const { generationId, stream } = await send();
		stream.text("hello");
		stream.finish();
		await t.runner.idle();
		const raw = await expectJson(
			t.request(`/api/generations/${generationId}/raw`),
			200,
			GenerationRawSchema,
		);
		expect(raw.generationId).toBe(generationId);
		expect(raw.requestBody).toBe('{"mock":true}');
		expect(raw.responseChunks.length).toBeGreaterThan(0);
		expect(raw.responseChunks[0]).toEqual({
			t: 0,
			data: expect.stringContaining("part-start"),
		});
	});

	it("returns empty raw data before anything was recorded", async () => {
		const user = addMessage(t.db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("hi"),
		});
		const generation = createGeneration(t.db, {
			conversationId,
			purpose: "reply",
			settings: { provider: "mock", model: "m" },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [user.id],
		});
		const raw = await expectJson(
			t.request(`/api/generations/${generation.id}/raw`),
			200,
			GenerationRawSchema,
		);
		expect(raw).toEqual({
			generationId: generation.id,
			requestBody: null,
			responseChunks: [],
		});
	});
});

describe("GET /api/generations/:id/events", () => {
	it("streams events with sequential ids until the terminal event", async () => {
		const { generationId, assistant, stream } = await send();
		const response = subscribe(generationId);
		stream.text("Hel", "lo");
		stream.finish();
		const events = await readEvents(response);
		expect(events.map((e) => e.event)).toEqual([
			"started",
			"part-start",
			"delta",
			"delta",
			"part-end",
			"usage",
			"finished",
		]);
		expect(events.map((e) => e.id)).toEqual([
			"1",
			"2",
			"3",
			"4",
			"5",
			"6",
			"7",
		]);
		expect(events[0]?.json).toEqual({
			type: "started",
			seq: 1,
			generationId,
			conversationId,
			purpose: "reply",
			messageId: assistant.id,
		});
		expect(events.at(-1)?.json).toMatchObject({
			type: "finished",
			seq: 7,
			finishReason: "stop",
			content: text("Hello"),
		});
	});

	it("resends only the events after Last-Event-ID on reconnect", async () => {
		const { generationId, stream } = await send();
		stream.text("a", "b");
		await settle();

		// Reconnect while running: replay after seq 3, then live events.
		const live = subscribe(generationId, "3");
		await settle();
		stream.text("c");
		stream.finish();
		const resumed = await readEvents(live);
		expect(resumed.map((e) => [e.id, e.event])).toEqual([
			["4", "delta"],
			["5", "part-end"],
			["6", "part-start"],
			["7", "delta"],
			["8", "part-end"],
			["9", "usage"],
			["10", "finished"],
		]);
		expect(resumed[1]?.json).toEqual({ type: "part-end", index: 0, seq: 5 });

		// Reconnect after the generation finished: the retained events are used.
		const late = await readEvents(subscribe(generationId, "8"));
		expect(late.map((e) => e.id)).toEqual(["9", "10"]);
		expect(late.at(-1)?.json).toMatchObject({
			type: "finished",
			content: text("ab").concat(text("c")),
		});
	});

	it("streams the error and aborted terminal events", async () => {
		const failed = await send("fail");
		failed.stream.fail({
			code: "authentication_failed",
			message: "Invalid API key",
			status: 401,
			details: { error: "bad key" },
			retryable: false,
		});
		const errorEvents = await readEvents(subscribe(failed.generationId));
		expect(errorEvents.at(-1)?.json).toMatchObject({
			type: "error",
			error: {
				code: "authentication_failed",
				message: "Invalid API key",
				status: 401,
				details: { error: "bad key" },
			},
			content: [],
		});
	});

	it("sends the stored final state once the live events are gone", async () => {
		await t.close();
		t = createTestContext({ eventRetentionMs: 0 });
		conversationId = createConversation(t.db, { title: "Chat" }).id;
		const { generationId, stream } = await send();
		stream.text("done");
		stream.finish();
		await t.runner.idle();
		await new Promise((resolve) => setTimeout(resolve, 5));

		const events = await readEvents(subscribe(generationId, "3"));
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ id: "0", event: "finished" });
		expect(events[0]?.json).toMatchObject({
			type: "finished",
			seq: 0,
			content: text("done"),
		});
	});

	it("keeps the generation running when a subscriber disconnects", async () => {
		const { generationId, stream } = await send();
		const res = await subscribe(generationId);
		const reader = res.body?.getReader();
		const first = await reader?.read();
		expect(new TextDecoder().decode(first?.value)).toContain("event: started");
		await reader?.cancel();
		stream.text("still here");
		stream.finish();
		await t.runner.idle();
		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.status).toBe("complete");
	});

	it("rejects a malformed Last-Event-ID", async () => {
		const { generationId, stream } = await send();
		stream.finish();
		await t.runner.idle();
		const error = await expectError(
			subscribe(generationId, "abc"),
			400,
			"validation_error",
		);
		expect(error.details?.target).toBe("header");
	});
});

describe("POST /api/generations/:id/abort", () => {
	it("aborts a running generation and keeps the partial output", async () => {
		const { generationId, assistant, stream } = await send();
		const events = subscribe(generationId);
		stream.emit(
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "partial" },
		);
		await settle();

		const result = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			AbortResultSchema,
		);
		expect(result.aborted).toBe(true);
		expect(result.generation).toMatchObject({
			id: generationId,
			status: "aborted",
			finishedAt: expect.any(Number),
		});
		expect(getMessage(t.db, assistant.id)).toMatchObject({
			status: "aborted",
			content: text("partial"),
		});
		expect(stream.request.signal?.aborted).toBe(true);
		const received = await readEvents(events);
		expect(received.at(-1)?.json).toMatchObject({
			type: "aborted",
			content: text("partial"),
		});

		const again = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			AbortResultSchema,
		);
		expect(again.aborted).toBe(false);
		expect(again.generation.status).toBe("aborted");
	});
});
