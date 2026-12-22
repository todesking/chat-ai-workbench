import { describe, expect, it } from "vitest";
import type { LlmCall, ModelContext, ToolRun } from "./api-types.ts";
import {
	contextOverlap,
	type GenerationStep,
	generationSteps,
	previousCallStep,
	sameAsStepLabel,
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

describe("contextOverlap", () => {
	const text = (value: string) => ({ type: "text" as const, text: value });
	const call = {
		type: "tool-call" as const,
		toolCallId: "t1",
		toolName: "web_fetch",
		input: { url: "https://example.com/" },
	};
	const result = {
		type: "tool-result" as const,
		toolCallId: "t1",
		toolName: "web_fetch",
		isError: false,
		output: { title: "A" },
	};
	const tool = {
		name: "web_fetch",
		description: "Fetches a URL",
		inputSchema: { type: "object", properties: { url: { type: "string" } } },
	};
	const first: ModelContext = {
		system: [{ source: "settings", text: "Be brief." }],
		tools: [tool],
		toolChoice: "auto",
		messages: [
			{
				role: "user",
				messageId: "m1",
				parts: [{ ref: { message: "m1", part: 0 }, part: text("Hi") }],
			},
			{
				role: "assistant",
				messageId: "m2",
				parts: [{ ref: { message: "m2", part: 0 }, part: text("Hello") }],
			},
			{
				role: "user",
				messageId: "m3",
				parts: [
					{ ref: { message: "m3", part: 0 }, part: text("Fetch it") },
					{ ref: { inline: text("note") }, part: text("note") },
				],
			},
		],
	};
	// The second call of the generation: the first call's input with the
	// output so far added as the last assistant message.
	const second: ModelContext = {
		...first,
		messages: [
			...first.messages,
			{
				role: "assistant",
				messageId: null,
				parts: [
					{ ref: { output: 0 }, part: call },
					{ ref: { output: 1 }, part: result },
				],
			},
		],
	};
	const third: ModelContext = {
		...second,
		messages: [
			...first.messages,
			{
				role: "assistant",
				messageId: null,
				parts: [
					{ ref: { output: 0 }, part: call },
					{ ref: { output: 1 }, part: result },
					{ ref: { output: 2 }, part: text("Done") },
				],
			},
		],
	};

	it("finds the input messages and the output so far again", () => {
		expect(contextOverlap(first, second)).toEqual({
			sameSystem: true,
			sameTools: true,
			sameMessages: 3,
			sameParts: 0,
		});
		expect(contextOverlap(second, third)).toEqual({
			sameSystem: true,
			sameTools: true,
			sameMessages: 3,
			sameParts: 2,
		});
	});

	it("compares the references, not what they resolve to", () => {
		const resolvedOtherwise: ModelContext = {
			...second,
			messages: second.messages.map((message) => ({
				...message,
				parts: message.parts.map((part) => ({ ...part, part: null })),
			})),
		};
		expect(contextOverlap(second, resolvedOtherwise)).toMatchObject({
			sameMessages: 4,
			sameParts: 0,
		});
	});

	it("tells when the system prompt or the tools differ", () => {
		expect(
			contextOverlap(first, {
				...first,
				system: [{ source: "app", text: "Be brief." }],
			}),
		).toMatchObject({ sameSystem: false, sameTools: true });
		expect(
			contextOverlap(first, {
				...first,
				system: [...first.system, { source: "app", text: "More." }],
			}),
		).toMatchObject({ sameSystem: false });
		expect(
			contextOverlap(first, {
				...first,
				tools: [{ ...tool, description: "Reads a URL" }],
			}),
		).toMatchObject({ sameSystem: true, sameTools: false });
		expect(
			contextOverlap(first, {
				...first,
				tools: [{ ...tool, inputSchema: { type: "object" } }],
			}),
		).toMatchObject({ sameTools: false });
		expect(contextOverlap(first, { ...first, tools: [] })).toMatchObject({
			sameTools: false,
		});
	});

	it("stops at a part whose treatment alone changed", () => {
		const [m1, m2, m3] = first.messages;
		if (m1 === undefined || m2 === undefined || m3 === undefined) {
			throw new Error("missing messages");
		}
		const elided: ModelContext = {
			...first,
			messages: [
				m1,
				m2,
				{
					...m3,
					parts: m3.parts.map((part, index) =>
						index === 1
							? { ...part, treatment: { type: "omitted" as const } }
							: part,
					),
				},
			],
		};
		expect(contextOverlap(first, elided)).toMatchObject({
			sameMessages: 2,
			sameParts: 1,
		});
		const placeholderChanged: ModelContext = {
			...elided,
			messages: [
				m1,
				m2,
				{
					...m3,
					parts: m3.parts.map((part, index) =>
						index === 1
							? {
									...part,
									treatment: { type: "elided" as const, placeholder: "x" },
								}
							: part,
					),
				},
			],
		};
		expect(contextOverlap(elided, placeholderChanged)).toMatchObject({
			sameMessages: 2,
			sameParts: 1,
		});
	});

	it("counts no parts of a next message with another message ID or role", () => {
		const [m1, m2] = first.messages;
		if (m1 === undefined || m2 === undefined) {
			throw new Error("missing messages");
		}
		expect(
			contextOverlap(first, {
				...first,
				messages: [m1, { ...m2, messageId: "other" }],
			}),
		).toMatchObject({ sameMessages: 1, sameParts: 0 });
		expect(
			contextOverlap(first, {
				...first,
				messages: [m1, { ...m2, role: "user" }],
			}),
		).toMatchObject({ sameMessages: 1, sameParts: 0 });
	});

	it("counts a message with fewer parts as the next message", () => {
		const [m1, m2, m3] = first.messages;
		if (m1 === undefined || m2 === undefined || m3 === undefined) {
			throw new Error("missing messages");
		}
		expect(
			contextOverlap(first, {
				...first,
				messages: [m1, m2, { ...m3, parts: m3.parts.slice(0, 1) }],
			}),
		).toMatchObject({ sameMessages: 2, sameParts: 1 });
	});
});

describe("previousCallStep", () => {
	const prefetch: GenerationStep = {
		kind: "prefetch",
		number: 1,
		toolRuns: [toolRun({ call: null })],
	};
	const first: GenerationStep = {
		kind: "llm",
		number: 2,
		llmCall: llmCall({ call: 0 }),
		toolRuns: [],
	};
	const second: GenerationStep = {
		kind: "llm",
		number: 3,
		llmCall: llmCall({ call: 1 }),
		toolRuns: [],
	};
	const steps = [prefetch, first, second];

	it("gives the step of the previous LLM call", () => {
		expect(previousCallStep(steps, second)).toBe(first);
	});

	it("gives null for the first LLM call and the prefetch", () => {
		expect(previousCallStep(steps, first)).toBeNull();
		expect(previousCallStep(steps, prefetch)).toBeNull();
	});
});

describe("sameAsStepLabel", () => {
	it("counts the messages and parts", () => {
		expect(sameAsStepLabel(2, { sameMessages: 3, sameParts: 2 })).toBe(
			"Same as step 2 (3 messages, 2 parts)",
		);
	});

	it("uses the singular for one and leaves out a zero count", () => {
		expect(sameAsStepLabel(1, { sameMessages: 1, sameParts: 0 })).toBe(
			"Same as step 1 (1 message)",
		);
		expect(sameAsStepLabel(4, { sameMessages: 0, sameParts: 1 })).toBe(
			"Same as step 4 (1 part)",
		);
	});
});
