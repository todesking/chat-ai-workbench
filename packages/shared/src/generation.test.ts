import { describe, expect, it } from "vitest";
import {
	GenerationErrorInfoSchema,
	GenerationLlmCallSchema,
	GenerationToolRunSchema,
	GenerationUsageSchema,
} from "./generation.ts";

describe("GenerationLlmCallSchema", () => {
	it("accepts a running and a finished call", () => {
		const running = {
			call: 0,
			startedAt: 1,
			finishedAt: null,
			attempts: [{ startedAt: 1 }],
			usage: null,
			finishReason: null,
			outputStart: 0,
			outputEnd: null,
		};
		expect(GenerationLlmCallSchema.parse(running)).toEqual(running);
		const finished = {
			call: 1,
			startedAt: 1,
			finishedAt: 5,
			attempts: [{ startedAt: 1, finishedAt: 2, status: 200 }],
			usage: { inputTokens: 10, outputTokens: 3 },
			providerUsage: { input_tokens: 10, details: [null, "a"] },
			finishReason: "tool-calls",
			outputStart: 2,
			outputEnd: 4,
		};
		expect(GenerationLlmCallSchema.parse(finished)).toEqual(finished);
	});

	it.each([
		{ call: 0, startedAt: 1, attempts: [] },
		{
			call: 0,
			startedAt: 1.5,
			finishedAt: null,
			attempts: [],
			usage: null,
			finishReason: null,
			outputStart: 0,
			outputEnd: null,
		},
		{
			call: 0,
			startedAt: 1,
			finishedAt: null,
			attempts: [],
			usage: { raw: {} },
			finishReason: null,
			outputStart: 0,
			outputEnd: null,
		},
	])("rejects %j", (call) => {
		expect(GenerationLlmCallSchema.safeParse(call).success).toBe(false);
	});
});

describe("GenerationToolRunSchema", () => {
	it("accepts a running and a finished tool run", () => {
		const running = {
			call: null,
			toolCallId: "app_1",
			toolName: "web_fetch",
			callPart: 0,
			resultPart: null,
			startedAt: 2,
			finishedAt: null,
			isError: null,
		};
		expect(GenerationToolRunSchema.parse(running)).toEqual(running);
		const finished = {
			...running,
			call: 0,
			resultPart: 3,
			finishedAt: 4,
			isError: true,
		};
		expect(GenerationToolRunSchema.parse(finished)).toEqual(finished);
	});

	it.each([
		{ toolCallId: "c", toolName: "t", callPart: 0, startedAt: 1 },
		{
			call: "0",
			toolCallId: "c",
			toolName: "t",
			callPart: 0,
			resultPart: null,
			startedAt: 1,
			finishedAt: null,
			isError: null,
		},
	])("rejects %j", (run) => {
		expect(GenerationToolRunSchema.safeParse(run).success).toBe(false);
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
