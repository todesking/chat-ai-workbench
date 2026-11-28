import { describe, expect, it } from "vitest";
import {
	ContentPartSchema,
	GenerationStepSchema,
	ToolCallPartSchema,
	ToolResultPartSchema,
} from "./json.ts";

const hash = "a".repeat(64);

describe("ToolCallPartSchema", () => {
	const valid: Record<string, unknown> = {
		type: "tool-call",
		toolCallId: "call_1",
		toolName: "web_fetch",
		input: { url: "https://example.com" },
	};

	it("accepts a tool call", () => {
		expect(ToolCallPartSchema.parse(valid)).toEqual(valid);
		const withMetadata = {
			...valid,
			input: null,
			providerMetadata: { openai: { itemId: "fc_1" } },
		};
		expect(ContentPartSchema.parse(withMetadata)).toEqual(withMetadata);
	});

	it.each(["toolCallId", "toolName", "input"])("requires %s", (key) => {
		const { [key]: _, ...rest } = valid;
		expect(ContentPartSchema.safeParse(rest).success).toBe(false);
	});

	it.each([
		{ toolCallId: "" },
		{ toolName: "" },
		{ input: () => 1 },
		{ extra: 1 },
	])("rejects %j", (change) => {
		expect(ContentPartSchema.safeParse({ ...valid, ...change }).success).toBe(
			false,
		);
	});
});

describe("ToolResultPartSchema", () => {
	const valid: Record<string, unknown> = {
		type: "tool-result",
		toolCallId: "call_1",
		toolName: "web_fetch",
		isError: false,
		output: { title: "Example", status: 200 },
	};

	it("accepts a tool result with and without blobs", () => {
		expect(ToolResultPartSchema.parse(valid)).toEqual(valid);
		const withBlobs = {
			...valid,
			body: { blobHash: hash, mediaType: "text/markdown" },
			raw: { blobHash: "0".repeat(64), mediaType: "text/html" },
		};
		expect(ContentPartSchema.parse(withBlobs)).toEqual(withBlobs);
		const error = { ...valid, isError: true, output: "timed out" };
		expect(ContentPartSchema.parse(error)).toEqual(error);
	});

	it.each(["toolCallId", "toolName", "isError", "output"])(
		"requires %s",
		(key) => {
			const { [key]: _, ...rest } = valid;
			expect(ContentPartSchema.safeParse(rest).success).toBe(false);
		},
	);

	it.each([
		{ toolCallId: "" },
		{ toolName: "" },
		{ isError: "no" },
		{ extra: 1 },
		{ body: { blobHash: "abc", mediaType: "text/plain" } },
		{ body: { blobHash: "A".repeat(64), mediaType: "text/plain" } },
		{ body: { blobHash: hash, mediaType: "" } },
		{ body: { blobHash: hash } },
		{ body: { blobHash: hash, mediaType: "text/plain", size: 1 } },
		{ raw: { blobHash: "g".repeat(64), mediaType: "text/html" } },
		{ raw: { mediaType: "text/html" } },
	])("rejects %j", (change) => {
		expect(ContentPartSchema.safeParse({ ...valid, ...change }).success).toBe(
			false,
		);
	});
});

describe("GenerationStepSchema", () => {
	it("accepts a running and a finished step", () => {
		const running = {
			startedAt: 1,
			attempts: [{ startedAt: 1 }],
			toolRuns: [],
		};
		expect(GenerationStepSchema.parse(running)).toEqual(running);
		const finished = {
			startedAt: 1,
			finishedAt: 5,
			attempts: [{ startedAt: 1, finishedAt: 2, status: 200 }],
			usage: { inputTokens: 10, outputTokens: 3 },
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
		{ startedAt: 1, toolRuns: [] },
		{ startedAt: 1, attempts: [] },
		{ startedAt: 1.5, attempts: [], toolRuns: [] },
		{ startedAt: 1, attempts: [], toolRuns: [{ toolCallId: "c" }] },
		{ startedAt: 1, attempts: [], toolRuns: [], extra: 1 },
	])("rejects %j", (step) => {
		expect(GenerationStepSchema.safeParse(step).success).toBe(false);
	});
});
