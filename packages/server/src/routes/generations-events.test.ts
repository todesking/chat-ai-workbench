import { createConversation } from "@caw/core";
import { getMessage, settle, withStatus } from "@caw/core/testing";
import { GenerationEventSchema, GenerationSchema } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	parseSse,
	type TestContext,
} from "../test-helpers.ts";
import { send, text } from "./test-helpers.ts";

let t: TestContext;
let conversationId: string;

beforeEach(() => {
	t = createTestContext();
	conversationId = createConversation(t.db, { title: "Chat" }).id;
});

afterEach(async () => {
	await t.close();
});

function subscribe(generationId: string, lastEventId?: string) {
	return t.request(`/api/generations/${generationId}/events`, {
		headers: lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId },
	});
}

async function readEvents(response: Response | Promise<Response>) {
	const res = await response;
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
	return parseSse(await res.text()).map((event) => {
		const json = JSON.parse(event.data);
		expect(GenerationEventSchema.safeParse(json).error).toBeUndefined();
		return { ...event, json };
	});
}

describe("GET /api/generations/:id/events", () => {
	it("streams events with sequential ids until the terminal event", async () => {
		const { generationId, assistant, stream } = await send(t, conversationId);
		const response = subscribe(generationId);
		stream.text("Hel", "lo");
		stream.finish();
		const events = await readEvents(response);
		expect(events.map((e) => e.event)).toEqual([
			"started",
			"llm-call-start",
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
			"8",
		]);
		expect(events[0]?.json).toEqual({
			type: "started",
			seq: 1,
			generationId,
			conversationId,
			purpose: "reply",
			messageId: assistant.id,
		});
		// Sent before the LLM call of a generation without tools too.
		expect(events[1]?.json).toEqual({
			type: "llm-call-start",
			seq: 2,
			call: 0,
			elidedToolResults: 0,
		});
		expect(events.at(-1)?.json).toMatchObject({
			type: "finished",
			seq: 8,
			finishReason: "stop",
			content: text("Hello"),
		});
	});

	it("resends only the events after Last-Event-ID on reconnect", async () => {
		const { generationId, stream } = await send(t, conversationId);
		stream.text("a", "b");
		await settle();

		// Reconnect while running: replay after seq 4, then live events.
		const live = subscribe(generationId, "4");
		await settle();
		stream.text("c");
		stream.finish();
		const resumed = await readEvents(live);
		expect(resumed.map((e) => [e.id, e.event])).toEqual([
			["5", "delta"],
			["6", "part-end"],
			["7", "part-start"],
			["8", "delta"],
			["9", "part-end"],
			["10", "usage"],
			["11", "finished"],
		]);
		expect(resumed[1]?.json).toEqual({ type: "part-end", index: 0, seq: 6 });

		// Reconnect after the generation finished: the retained events are used.
		const late = await readEvents(subscribe(generationId, "9"));
		expect(late.map((e) => e.id)).toEqual(["10", "11"]);
		expect(late.at(-1)?.json).toMatchObject({
			type: "finished",
			content: text("ab").concat(text("c")),
		});
	});

	it("streams the error and aborted terminal events", async () => {
		const failed = await send(t, conversationId, "fail");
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
		const { generationId, stream } = await send(t, conversationId);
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
		const { generationId, stream } = await send(t, conversationId);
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
		const { generationId, stream } = await send(t, conversationId);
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
	function getGeneration(id: string) {
		return expectJson(
			t.request(`/api/generations/${id}`),
			200,
			GenerationSchema,
		);
	}

	it("aborts a running generation and keeps the partial output", async () => {
		const { generationId, assistant, stream } = await send(t, conversationId);
		const events = subscribe(generationId);
		stream.emit(
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "partial" },
		);
		await settle();

		const result = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			GenerationSchema,
		);
		expect(result).toMatchObject({
			id: generationId,
			status: "aborted",
			messageId: assistant.id,
			output: text("partial"),
			finishedAt: expect.any(Number),
		});
		expect(result).toEqual(await getGeneration(generationId));
		expect(withStatus(t.db, getMessage(t.db, assistant.id))).toMatchObject({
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
			GenerationSchema,
		);
		expect(again).toEqual(result);
	});

	it("returns a finished generation as it is", async () => {
		const { generationId, stream } = await send(t, conversationId);
		stream.text("done");
		stream.finish();
		await t.runner.idle();
		const result = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			GenerationSchema,
		);
		expect(result).toMatchObject({
			id: generationId,
			status: "complete",
			output: text("done"),
		});
		expect(result).toEqual(await getGeneration(generationId));
	});
});
