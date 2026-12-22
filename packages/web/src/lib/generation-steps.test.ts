import { describe, expect, it } from "vitest";
import type { LlmCall, ToolRun } from "./api-types.ts";
import { generationSteps } from "./generation-steps.ts";

const llmCall = (overrides: Partial<LlmCall>): LlmCall => ({
	call: 0,
	startedAt: 1000,
	finishedAt: 1500,
	attempts: [],
	usage: null,
	finishReason: "stop",
	outputStart: 0,
	outputEnd: 1,
	...overrides,
});

const toolRun = (overrides: Partial<ToolRun>): ToolRun => ({
	call: 0,
	toolCallId: "t",
	toolName: "web_fetch",
	callPart: 0,
	resultPart: null,
	startedAt: 1000,
	finishedAt: null,
	isError: null,
	...overrides,
});

describe("generationSteps", () => {
	it("is empty without LLM calls or tool runs", () => {
		expect(generationSteps({ llmCalls: [], toolRuns: [] })).toEqual([]);
	});

	it("gives each LLM call with the tool runs it asked for", () => {
		const first = llmCall({ call: 0, finishReason: "tool-calls" });
		const second = llmCall({ call: 1 });
		const a = toolRun({ call: 0, toolCallId: "a" });
		const b = toolRun({ call: 0, toolCallId: "b" });
		expect(
			generationSteps({ llmCalls: [first, second], toolRuns: [a, b] }),
		).toEqual([
			{ kind: "llm", number: 1, llmCall: first, toolRuns: [a, b] },
			{ kind: "llm", number: 2, llmCall: second, toolRuns: [] },
		]);
	});

	it("puts the tool runs without an LLM call first as the prefetch", () => {
		const call = llmCall({ call: 0 });
		const p1 = toolRun({ call: null, toolCallId: "p1" });
		const p2 = toolRun({ call: null, toolCallId: "p2" });
		const a = toolRun({ call: 0, toolCallId: "a" });
		expect(
			generationSteps({ llmCalls: [call], toolRuns: [p1, a, p2] }),
		).toEqual([
			{ kind: "prefetch", number: 1, toolRuns: [p1, p2] },
			{ kind: "llm", number: 2, llmCall: call, toolRuns: [a] },
		]);
	});

	it("gives the prefetch alone when no LLM call was made", () => {
		const p1 = toolRun({ call: null, toolCallId: "p1" });
		expect(generationSteps({ llmCalls: [], toolRuns: [p1] })).toEqual([
			{ kind: "prefetch", number: 1, toolRuns: [p1] },
		]);
	});
});
