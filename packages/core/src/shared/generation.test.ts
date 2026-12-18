import { describe, expect, it } from "vitest";
import {
	GenerationErrorInfoSchema,
	GenerationStepSchema,
	GenerationUsageSchema,
} from "./generation.ts";

describe("GenerationStepSchema", () => {
	it("accepts a running and a finished step", () => {
		const running = {
			kind: "llm",
			startedAt: 1,
			attempts: [{ startedAt: 1 }],
			toolRuns: [],
		};
		expect(GenerationStepSchema.parse(running)).toEqual(running);
		const finished = {
			kind: "llm",
			startedAt: 1,
			finishedAt: 5,
			attempts: [{ startedAt: 1, finishedAt: 2, status: 200 }],
			usage: { inputTokens: 10, outputTokens: 3 },
			providerUsage: { input_tokens: 10, details: [null, "a"] },
			finishReason: "tool-calls",
			toolRuns: [
				{ toolCallId: "call_1", toolName: "web_fetch", startedAt: 2 },
				{
					toolCallId: "call_2",
					toolName: "web_fetch",
					startedAt: 2,
					finishedAt: 4,
					isError: true,
				},
			],
		};
		expect(GenerationStepSchema.parse(finished)).toEqual(finished);
	});

	it.each([
		{ attempts: [], toolRuns: [] },
		{ startedAt: 1, attempts: [], toolRuns: [] },
		{ kind: "tool", startedAt: 1, attempts: [], toolRuns: [] },
		{ startedAt: 1, toolRuns: [] },
		{ kind: "llm", startedAt: 1, attempts: [] },
		{ kind: "llm", startedAt: 1.5, attempts: [], toolRuns: [] },
		{
			kind: "llm",
			startedAt: 1,
			attempts: [],
			toolRuns: [{ toolCallId: "c" }],
		},
		{ kind: "llm", startedAt: 1, attempts: [], toolRuns: [], extra: 1 },
		{
			kind: "llm",
			startedAt: 1,
			attempts: [],
			toolRuns: [],
			usage: { raw: {} },
		},
	])("rejects %j", (step) => {
		expect(GenerationStepSchema.safeParse(step).success).toBe(false);
	});
});

describe("GenerationUsageSchema", () => {
	it("accepts the token counts", () => {
		const usage = {
			inputTokens: 1,
			outputTokens: 2,
			totalTokens: 3,
			reasoningTokens: 0,
			cachedInputTokens: 4,
			cacheWriteInputTokens: 5,
		};
		expect(GenerationUsageSchema.parse(usage)).toEqual(usage);
		expect(GenerationUsageSchema.parse({})).toEqual({});
	});

	it.each([
		{ inputTokens: 1, raw: { prompt_tokens: 1 } },
		{ providerUsage: {} },
		{ inputTokens: "1" },
	])("rejects %j", (usage) => {
		expect(GenerationUsageSchema.safeParse(usage).success).toBe(false);
	});
});

describe("GenerationErrorInfoSchema", () => {
	it("accepts an error with an HTTP status and details", () => {
		const error = {
			code: "rate_limited",
			message: "Too many requests",
			status: 429,
			details: { retryAfter: 3 },
		};
		expect(GenerationErrorInfoSchema.parse(error)).toEqual(error);
		expect(
			GenerationErrorInfoSchema.parse({ code: "aborted", message: "" }),
		).toEqual({ code: "aborted", message: "" });
	});

	it.each([429.5, "429"])("rejects the status %j", (status) => {
		expect(
			GenerationErrorInfoSchema.safeParse({ code: "c", message: "m", status })
				.success,
		).toBe(false);
	});
});
