import type { GenerationEventData as EventData } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	applyGenerationEvent,
	initialLiveGeneration,
	type LiveGeneration,
	type ToolPart,
} from "./generation-events.ts";

function run(events: EventData[], start = initialLiveGeneration()) {
	return events.reduce<LiveGeneration>(
		(state, event, i) => applyGenerationEvent(state, { ...event, seq: i + 1 }),
		start,
	);
}

const started: EventData = {
	type: "started",
	generationId: "g",
	conversationId: "c",
	purpose: "reply",
	messageId: "m",
};

describe("applyGenerationEvent", () => {
	it("builds parts from part-start and delta events", () => {
		const state = run([
			started,
			{ type: "part-start", index: 3, partType: "reasoning" },
			{ type: "delta", index: 3, text: "Think" },
			{ type: "delta", index: 3, text: "ing" },
			{ type: "part-end", index: 3 },
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Hello" },
			{ type: "usage", usage: { totalTokens: 12 } },
		]);
		expect(state.status).toBe("running");
		expect(state.content).toEqual([
			{ type: "reasoning", text: "Thinking" },
			{ type: "text", text: "Hello" },
		]);
		expect(state.usage).toEqual({ totalTokens: 12 });
	});

	it("places tool parts at their index between streamed parts", () => {
		const call: ToolPart = {
			type: "tool-call",
			toolCallId: "c1",
			toolName: "web_fetch",
			input: { url: "https://example.com" },
		};
		const result: ToolPart = {
			type: "tool-result",
			toolCallId: "c1",
			toolName: "web_fetch",
			isError: false,
			output: { title: "Example" },
		};
		const state = run([
			started,
			{ type: "llm-call-start", call: 0, elidedToolResults: 0 },
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Let me look." },
			{ type: "part-end", index: 0 },
			{ type: "part", index: 1, part: call },
			{ type: "part", index: 2, part: result },
			{ type: "llm-call-start", call: 1, elidedToolResults: 0 },
			{ type: "part-start", index: 3, partType: "text" },
			{ type: "delta", index: 3, text: "Done" },
		]);
		expect(state.content).toEqual([
			{ type: "text", text: "Let me look." },
			call,
			result,
			{ type: "text", text: "Done" },
		]);
	});

	it("replaces the part already at a tool part's index", () => {
		const call: ToolPart = {
			type: "tool-call",
			toolCallId: "c1",
			toolName: "t",
			input: {},
		};
		const state = run([
			started,
			{ type: "part", index: 0, part: call },
			{ type: "part", index: 0, part: { ...call, input: { a: 1 } } },
		]);
		expect(state.content).toEqual([{ ...call, input: { a: 1 } }]);
	});

	it("places a compaction where it came between streamed parts", () => {
		const compaction = {
			type: "compaction" as const,
			providerMetadata: { openai: { itemId: "cmp_1" } },
		};
		const state = run([
			started,
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Before" },
			{ type: "part", index: 1, part: compaction },
			{ type: "part-start", index: 2, partType: "text" },
			{ type: "delta", index: 2, text: "After" },
		]);
		expect(state.content).toEqual([
			{ type: "text", text: "Before" },
			compaction,
			{ type: "text", text: "After" },
		]);
	});

	it("goes on with a text after a source placed in the middle of it", () => {
		const source = {
			type: "source" as const,
			sourceId: "turn0url0",
			title: "Example",
		};
		const state = run([
			started,
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "A claim." },
			{ type: "part", index: 1, part: source },
			{ type: "delta", index: 0, text: " More" },
			{ type: "part-end", index: 0 },
			{ type: "part-start", index: 2, partType: "text" },
			{ type: "delta", index: 2, text: "Next" },
		]);
		expect(state.content).toEqual([
			{ type: "text", text: "A claim. More" },
			source,
			{ type: "text", text: "Next" },
		]);
	});

	it("resets on a replayed started event", () => {
		const partial = run([
			started,
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Hel" },
		]);
		const replayed = run(
			[
				started,
				{ type: "part-start", index: 0, partType: "text" },
				{ type: "delta", index: 0, text: "Hello" },
			],
			partial,
		);
		expect(replayed.content).toEqual([{ type: "text", text: "Hello" }]);
	});

	it("uses the final content of terminal events", () => {
		const finished = run([
			started,
			{
				type: "finished",
				finishReason: "stop",
				usage: { totalTokens: 3 },
				content: [{ type: "text", text: "Done" }],
			},
		]);
		expect(finished).toMatchObject({
			status: "complete",
			content: [{ type: "text", text: "Done" }],
			usage: { totalTokens: 3 },
		});

		const failed = run([
			started,
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Part" },
			{
				type: "error",
				error: { code: "provider_error", message: "Boom", details: { a: 1 } },
				content: null,
			},
		]);
		expect(failed).toMatchObject({
			status: "error",
			content: [{ type: "text", text: "Part" }],
			error: { code: "provider_error", message: "Boom" },
		});

		expect(run([{ type: "aborted", content: [] }]).status).toBe("aborted");
	});

	it("has the count of elided tool results of the last LLM call", () => {
		expect(run([started]).elidedToolResults).toBeNull();
		const first = run([
			started,
			{ type: "llm-call-start", call: 0, elidedToolResults: 0 },
		]);
		expect(first.elidedToolResults).toBe(0);
		const second = run(
			[
				{ type: "llm-call-start", call: 1, elidedToolResults: 3 },
				{ type: "part-start", index: 0, partType: "text" },
				{ type: "delta", index: 0, text: "Done" },
				{ type: "aborted", content: null },
			],
			first,
		);
		expect(second.elidedToolResults).toBe(3);
	});

	it("tracks retries until output arrives", () => {
		const waiting = run([
			started,
			{ type: "retrying", attempt: 1, delayMs: 1000, reason: "rate limited" },
		]);
		expect(waiting.retrying).toEqual({
			attempt: 1,
			delayMs: 1000,
			reason: "rate limited",
		});
		const resumed = run(
			[{ type: "part-start", index: 0, partType: "text" }],
			waiting,
		);
		expect(resumed.retrying).toBeNull();
	});
});
