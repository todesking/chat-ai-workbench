import { describe, expect, it } from "vitest";
import {
	GENERATION_EVENT_TYPES,
	type GenerationEvent,
	GenerationEventSchema,
	isTerminalEvent,
} from "./generation-events.ts";

const events: GenerationEvent[] = [
	{
		seq: 1,
		type: "started",
		generationId: "g",
		conversationId: "c",
		purpose: "reply",
		messageId: null,
	},
	{ seq: 2, type: "llm-call-start", call: 0, elidedToolResults: 0 },
	{ seq: 3, type: "part-start", index: 0, partType: "reasoning" },
	{ seq: 4, type: "delta", index: 0, text: "Hi" },
	{
		seq: 5,
		type: "part-end",
		index: 0,
		providerMetadata: { openai: { itemId: "x" } },
	},
	{
		seq: 6,
		type: "part",
		index: 1,
		part: { type: "tool-call", toolCallId: "t", toolName: "f", input: {} },
	},
	{ seq: 7, type: "usage", usage: { totalTokens: 3 } },
	{ seq: 8, type: "retrying", attempt: 1, delayMs: 500, reason: "429" },
	{
		seq: 9,
		type: "finished",
		finishReason: "stop",
		usage: null,
		content: [{ type: "text", text: "Hi" }],
	},
	{ seq: 0, type: "error", error: { code: "x", message: "m" }, content: null },
	{ seq: 0, type: "aborted", content: null },
];

describe("GenerationEventSchema", () => {
	it("accepts every event type", () => {
		for (const event of events) {
			expect(GenerationEventSchema.parse(event)).toEqual(event);
		}
		expect(events.map((event) => event.type)).toEqual(GENERATION_EVENT_TYPES);
	});

	it("accepts a source as a part", () => {
		const part = { type: "source", sourceId: "turn0url0", title: "A" };
		const event = { seq: 1, type: "part", index: 1, part };
		expect(GenerationEventSchema.parse(event)).toEqual(event);
	});

	it("rejects unknown types, missing fields and a missing seq", () => {
		expect(GenerationEventSchema.safeParse({ seq: 1, type: "x" }).success).toBe(
			false,
		);
		expect(
			GenerationEventSchema.safeParse({ seq: 1, type: "delta", index: 0 })
				.success,
		).toBe(false);
		expect(
			GenerationEventSchema.safeParse({ type: "delta", index: 0, text: "" })
				.success,
		).toBe(false);
	});
});

describe("isTerminalEvent", () => {
	it("is true for finished, error and aborted", () => {
		expect(events.filter(isTerminalEvent).map((event) => event.type)).toEqual([
			"finished",
			"error",
			"aborted",
		]);
	});
});
