import { describe, expect, it } from "vitest";
import {
	ContentPartSchema,
	ToolCallPartSchema,
	ToolResultPartSchema,
} from "./content.ts";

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
		const byApp = { ...valid, origin: "app" };
		expect(ContentPartSchema.parse(byApp)).toEqual(byApp);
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
		{ origin: "model" },
	])("rejects %j", (change) => {
		expect(ContentPartSchema.safeParse({ ...valid, ...change }).success).toBe(
			false,
		);
	});
});

describe("CompactionPartSchema", () => {
	it("requires the provider's metadata", () => {
		const part = {
			type: "compaction",
			providerMetadata: { openai: { itemId: "cmp_1" } },
		};
		expect(ContentPartSchema.parse(part)).toEqual(part);
		expect(ContentPartSchema.safeParse({ type: "compaction" }).success).toBe(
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

	it("accepts the sources of a result", () => {
		const withSources = {
			...valid,
			sources: [
				{
					sourceId: "turn0url0",
					url: "https://example.com/a",
					title: "A",
					snippet: "About A",
					attribution: "Example",
					publishedAt: 1_700_000_000_000,
				},
				{ sourceId: "turn0file0", title: "Memo" },
			],
		};
		expect(ContentPartSchema.parse(withSources)).toEqual(withSources);
	});

	it.each([
		{ sourceId: "turn0url0" },
		{ sourceId: "turn 0", title: "A" },
		{ type: "source", sourceId: "turn0url0", title: "A" },
	])("rejects the source %j", (source) => {
		expect(
			ContentPartSchema.safeParse({ ...valid, sources: [source] }).success,
		).toBe(false);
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

describe("SourcePartSchema", () => {
	const valid = {
		type: "source",
		sourceId: "turn0search3",
		url: "https://example.com/a",
		title: "A",
		snippet: "About A",
		attribution: "Example",
		publishedAt: 1_700_000_000_000,
	};

	it("accepts a source", () => {
		expect(ContentPartSchema.parse(valid)).toEqual(valid);
		const titleOnly = { type: "source", sourceId: "block5", title: "B" };
		expect(ContentPartSchema.parse(titleOnly)).toEqual(titleOnly);
		const urlOnly = { type: "source", sourceId: "a_b-1", url: "x" };
		expect(ContentPartSchema.parse(urlOnly)).toEqual(urlOnly);
	});

	it.each([
		{ sourceId: "" },
		{ sourceId: "turn 0" },
		{ sourceId: "a.b" },
		{ publishedAt: 1.5 },
		{ extra: 1 },
	])("rejects %o", (change) => {
		expect(ContentPartSchema.safeParse({ ...valid, ...change }).success).toBe(
			false,
		);
	});

	it("requires a url or a title", () => {
		const { url: _, title: __, ...rest } = valid;
		expect(ContentPartSchema.safeParse(rest).success).toBe(false);
	});
});
