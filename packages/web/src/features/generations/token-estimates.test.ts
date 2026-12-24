import { describe, expect, it } from "vitest";
import type {
	ContentPart,
	LlmCallTokens,
	ModelContextMessage,
	TokenEstimate,
} from "../../api/types.ts";
import { llmCall } from "../../test-fixtures.ts";
import { sumTokens } from "../tools/token-estimate.ts";
import type { GenerationStep } from "./generation-steps.ts";
import {
	foldedMessageTokens,
	inputTokenSummary,
	isSoleMessageItem,
	messagePartTokens,
	outputTokenSummary,
	slicePartTokens,
	stepOutputTokens,
} from "./token-estimates.ts";

const t = (tokens: number, cachedTokens = 0): TokenEstimate => ({
	tokens,
	cachedTokens,
});

const input = (
	overrides: Partial<LlmCallTokens["input"]> = {},
): LlmCallTokens["input"] => ({
	scaled: true,
	unattributed: 0,
	system: [],
	tools: [],
	messages: [],
	...overrides,
});

const output = (
	overrides: Partial<NonNullable<LlmCallTokens["output"]>> = {},
): NonNullable<LlmCallTokens["output"]> => ({
	scaled: true,
	unattributed: 0,
	start: 0,
	parts: [],
	...overrides,
});

const toolCall: ContentPart = {
	type: "tool-call",
	toolCallId: "c1",
	toolName: "web_fetch",
	input: {},
};
const toolResult = (output: string): ContentPart => ({
	type: "tool-result",
	toolCallId: "c1",
	toolName: "web_fetch",
	isError: false,
	output,
});

const message: ModelContextMessage = {
	role: "assistant",
	messageId: "a1",
	parts: [
		{ ref: { message: "a1", part: 0 }, part: { type: "text", text: "Hi" } },
		{ ref: { message: "a1", part: 1 }, part: toolCall },
		{ ref: { message: "a1", part: 2 }, part: toolResult("first") },
		{ ref: { message: "a1", part: 3 }, part: null },
		{ ref: { message: "a1", part: 4 }, part: toolResult("again") },
	],
};

describe("messagePartTokens", () => {
	it("gives each part its estimate by position", () => {
		const tokens = messagePartTokens(message, [t(1), t(2), t(3), null, null]);
		expect(tokens.parts).toEqual([t(1), t(2), t(3), null, null]);
	});

	it("finds the estimate of a tool call's first counted result by its ID", () => {
		const tokens = messagePartTokens(message, [t(1), t(2), null, null, t(4)]);
		expect(tokens.results).toEqual(new Map([["c1", t(4)]]));
		expect(
			messagePartTokens(message, [t(1), t(2), t(3), null, t(4)]).results,
		).toEqual(new Map([["c1", t(3)]]));
	});

	it("counts nothing without estimates, or for parts they lack", () => {
		expect(messagePartTokens(message, undefined)).toEqual({
			parts: [null, null, null, null, null],
			results: new Map(),
		});
		expect(messagePartTokens(message, [t(1)]).parts).toEqual([
			t(1),
			null,
			null,
			null,
			null,
		]);
	});

	it("slices the parts of a split message, keeping the results", () => {
		const tokens = messagePartTokens(message, [t(1), t(2), t(3), null, null]);
		expect(slicePartTokens(tokens, 1)).toEqual({
			parts: [t(2), t(3), null, null],
			results: tokens.results,
		});
		expect(slicePartTokens(tokens, 0, 1).parts).toEqual([t(1)]);
		expect(sumTokens(slicePartTokens(tokens, 1).parts)).toEqual(t(5));
	});
});

describe("foldedMessageTokens", () => {
	const messages = [
		{ parts: [t(1, 1), null] },
		{ parts: [t(2, 2)] },
		{ parts: [t(4, 1), t(8), t(16)] },
	];

	it("adds the folded messages and the folded parts of the next", () => {
		expect(foldedMessageTokens(messages, 2, 0)).toEqual(t(3, 3));
		expect(foldedMessageTokens(messages, 2, 2)).toEqual(t(15, 4));
		expect(foldedMessageTokens(messages, 0, 1)).toEqual(t(1, 1));
	});

	it("is null when nothing folded is counted", () => {
		expect(foldedMessageTokens([{ parts: [null] }], 1, 0)).toBeNull();
	});
});

describe("inputTokenSummary", () => {
	const estimates = input({
		system: [t(10, 10)],
		tools: [t(20, 5)],
		messages: [{ parts: [t(30), null] }],
	});

	it("gives the reported input tokens and the cached ones", () => {
		expect(
			inputTokenSummary(estimates, {
				inputTokens: 1200,
				cachedInputTokens: 15,
			}),
		).toEqual(["1,200 tokens", "15 cached"]);
	});

	it("adds the estimates up without a reported count", () => {
		expect(inputTokenSummary({ ...estimates, scaled: false }, null)).toEqual([
			"60 tokens",
			"estimated with a generic tokenizer",
		]);
	});

	it("tells how many reported tokens are not broken down", () => {
		expect(
			inputTokenSummary(
				{ ...estimates, scaled: false, unattributed: 300 },
				{ inputTokens: 360 },
			),
		).toEqual([
			"360 tokens",
			"estimated with a generic tokenizer",
			"300 tokens not broken down (files, hosted tools or compacted history)",
		]);
		expect(
			inputTokenSummary(
				input({ messages: [{ parts: [t(0)] }], unattributed: 1 }),
				{ inputTokens: 1 },
			),
		).toEqual(["1 token", "1 token not broken down"]);
	});
});

describe("outputTokenSummary", () => {
	const text: ContentPart = { type: "text", text: "Answer" };
	const reasoning: ContentPart = { type: "reasoning", text: "Thinking" };

	it("gives the reported output and reasoning tokens", () => {
		expect(
			outputTokenSummary(
				output({ parts: [30, 70] }),
				{ outputTokens: 100, reasoningTokens: 30 },
				[reasoning, text],
			),
		).toEqual(["100 tokens", "30 reasoning"]);
	});

	it("leaves out reasoning tokens reported as 0", () => {
		expect(
			outputTokenSummary(
				output({ parts: [1] }),
				{ outputTokens: 1, reasoningTokens: 0 },
				[text],
			),
		).toEqual(["1 token"]);
	});

	it("adds the estimates up without a reported count", () => {
		expect(
			outputTokenSummary(
				output({ scaled: false, unattributed: null, parts: [5, null, 7] }),
				null,
				[text],
			),
		).toEqual(["12 tokens", "estimated with a generic tokenizer"]);
	});

	it("tells reasoning tokens reported without reasoning text", () => {
		expect(
			outputTokenSummary(
				output({ unattributed: 40, start: 1, parts: [60] }),
				{ outputTokens: 100, reasoningTokens: 40 },
				[reasoning, text],
			),
		).toEqual([
			"100 tokens",
			"40 reasoning",
			"40 reasoning tokens without reasoning text",
		]);
	});

	it("tells reasoning tokens of reasoning parts that are all without text", () => {
		const empty: ContentPart = { type: "reasoning", text: "" };
		expect(
			outputTokenSummary(
				output({ unattributed: 40, parts: [null, 60, null] }),
				{ outputTokens: 100, reasoningTokens: 40 },
				[empty, text, empty],
			),
		).toEqual([
			"100 tokens",
			"40 reasoning",
			"40 reasoning tokens without reasoning text",
		]);
	});

	it("does not call the rest reasoning when a part without text took the reasoning tokens", () => {
		expect(
			outputTokenSummary(
				output({ unattributed: 40, parts: [960] }),
				{ outputTokens: 1000, reasoningTokens: 960 },
				[{ type: "reasoning", text: "" }],
			),
		).toEqual(["1,000 tokens", "960 reasoning", "40 tokens not broken down"]);
	});

	it("tells the tokens of parts that cannot be counted", () => {
		expect(
			outputTokenSummary(
				output({ scaled: false, unattributed: 9, parts: [3, null] }),
				{ outputTokens: 12 },
				[text, { type: "file", mediaType: "image/png", blobHash: "h" }],
			),
		).toEqual([
			"12 tokens",
			"estimated with a generic tokenizer",
			"9 tokens not broken down (files)",
		]);
	});
});

describe("with a compaction", () => {
	const text: ContentPart = { type: "text", text: "Answer" };
	const compaction: ContentPart = {
		type: "compaction",
		providerMetadata: { openai: { itemId: "cmp_1" } },
	};
	const compacted = (index: number, part: ContentPart) => ({
		ref: { message: "a1", part: index },
		treatment: { type: "compacted" as const },
		part,
	});

	it("does not count what it stands for as an item", () => {
		const sent = { ref: { message: "a1", part: 2 }, part: text };
		expect(isSoleMessageItem([compacted(0, text), sent])).toBe(true);
		expect(
			isSoleMessageItem([compacted(0, text), compacted(1, toolCall)]),
		).toBe(false);
	});

	it("names it among the output that cannot be counted", () => {
		const file: ContentPart = {
			type: "file",
			mediaType: "image/png",
			blobHash: "h",
		};
		const note = (...written: ContentPart[]) =>
			outputTokenSummary(
				output({
					scaled: false,
					unattributed: 9,
					start: 1,
					parts: written.map(() => null),
				}),
				{ outputTokens: 9 },
				[compaction, ...written],
			).at(-1);
		expect(note(text, compaction)).toBe(
			"9 tokens not broken down (compacted history)",
		);
		expect(note(file, compaction)).toBe(
			"9 tokens not broken down (files and compacted history)",
		);
		expect(note(file)).toBe("9 tokens not broken down (files)");
	});
});

describe("stepOutputTokens", () => {
	const step: GenerationStep = {
		kind: "llm",
		number: 2,
		llmCall: llmCall({ call: 1, outputStart: 2, outputEnd: 4 }),
		toolRuns: [
			{
				call: 1,
				toolCallId: "c1",
				toolName: "web_fetch",
				callPart: 3,
				resultPart: 4,
				startedAt: 1000,
				finishedAt: 1100,
				isError: false,
			},
		],
	};

	it("gives the estimates in the order of the step's output, tool results uncounted", () => {
		expect(
			stepOutputTokens(step, 5, output({ start: 2, parts: [6, 9] })),
		).toEqual({ parts: [t(6), t(9), null], results: new Map() });
	});

	it("counts nothing without estimates of the output", () => {
		expect(stepOutputTokens(step, 5, null)).toBeUndefined();
		expect(stepOutputTokens(step, 5, undefined)).toBeUndefined();
	});

	it("leaves parts not counted without a count", () => {
		expect(
			stepOutputTokens(step, 5, output({ start: 2, parts: [null, 9] })),
		).toEqual({ parts: [null, t(9), null], results: new Map() });
	});
});
