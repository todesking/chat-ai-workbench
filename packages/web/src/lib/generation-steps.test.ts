import { describe, expect, it } from "vitest";
import type { LlmCall, ToolRun } from "./api-types.ts";
import {
	type GenerationStep,
	generationSteps,
	stepLabel,
	stepOutput,
} from "./generation-steps.ts";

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

describe("stepOutput", () => {
	// Stands for the output's parts; each is its own position.
	const output = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"];

	it("gives each LLM call's range and the results of its tools", () => {
		const steps = generationSteps({
			llmCalls: [
				llmCall({ call: 0, outputStart: 0, outputEnd: 3 }),
				llmCall({ call: 1, outputStart: 5, outputEnd: 7 }),
			],
			toolRuns: [
				toolRun({ call: 0, toolCallId: "a", callPart: 1, resultPart: 4 }),
				toolRun({ call: 0, toolCallId: "b", callPart: 2, resultPart: 3 }),
			],
		});
		expect(steps.map((step) => stepOutput(output, step))).toEqual([
			["p0", "p1", "p2", "p3", "p4"],
			["p5", "p6"],
		]);
	});

	it("gives the prefetch's tool calls and results", () => {
		const [prefetch] = generationSteps({
			llmCalls: [llmCall({ call: 0, outputStart: 4, outputEnd: 5 })],
			toolRuns: [
				toolRun({ call: null, toolCallId: "a", callPart: 0, resultPart: 2 }),
				toolRun({ call: null, toolCallId: "b", callPart: 1, resultPart: 3 }),
			],
		});
		expect(prefetch?.kind).toBe("prefetch");
		expect(prefetch && stepOutput(output, prefetch)).toEqual([
			"p0",
			"p1",
			"p2",
			"p3",
		]);
	});

	it("reads to the end of the output while the call has no end", () => {
		const step: GenerationStep = {
			kind: "llm",
			number: 1,
			llmCall: llmCall({ outputStart: 4, outputEnd: null }),
			toolRuns: [],
		};
		expect(stepOutput(output, step)).toEqual(["p4", "p5", "p6"]);
	});

	it("leaves out tool runs without a result", () => {
		const step: GenerationStep = {
			kind: "llm",
			number: 1,
			llmCall: llmCall({ outputStart: 0, outputEnd: 2 }),
			toolRuns: [toolRun({ callPart: 1, resultPart: null })],
		};
		expect(stepOutput(output, step)).toEqual(["p0", "p1"]);
		const prefetch: GenerationStep = {
			kind: "prefetch",
			number: 1,
			toolRuns: [toolRun({ call: null, callPart: 0, resultPart: null })],
		};
		expect(stepOutput(output, prefetch)).toEqual(["p0"]);
	});

	it("leaves out positions outside the output", () => {
		const step: GenerationStep = {
			kind: "llm",
			number: 1,
			llmCall: llmCall({ outputStart: 5, outputEnd: 9 }),
			toolRuns: [toolRun({ callPart: 6, resultPart: 12 })],
		};
		expect(stepOutput(output, step)).toEqual(["p5", "p6"]);
		const prefetch: GenerationStep = {
			kind: "prefetch",
			number: 1,
			toolRuns: [toolRun({ call: null, callPart: -1, resultPart: 7 })],
		};
		expect(stepOutput(output, prefetch)).toEqual([]);
	});
});

describe("stepLabel", () => {
	const llmStep = (overrides: Partial<LlmCall>): GenerationStep => ({
		kind: "llm",
		number: 2,
		llmCall: llmCall(overrides),
		toolRuns: [],
	});

	it("names the prefetch", () => {
		expect(
			stepLabel({
				kind: "prefetch",
				number: 1,
				toolRuns: [toolRun({ call: null })],
			}),
		).toBe("Step 1 · URL prefetch");
	});

	it("gives an LLM call's finish reason", () => {
		expect(stepLabel(llmStep({ finishReason: "tool-calls" }))).toBe(
			"Step 2 · tool-calls",
		);
	});

	it("says running while the call has not finished", () => {
		expect(stepLabel(llmStep({ finishReason: null, finishedAt: null }))).toBe(
			"Step 2 · running",
		);
	});

	it("gives only the number for a finished call without a finish reason", () => {
		expect(stepLabel(llmStep({ finishReason: null, finishedAt: 1500 }))).toBe(
			"Step 2",
		);
	});
});
