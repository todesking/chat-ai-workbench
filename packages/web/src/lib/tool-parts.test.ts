import { describe, expect, it } from "vitest";
import {
	blobUrl,
	displayItems,
	type ToolCallPart,
	type ToolResultPart,
	toolStatus,
	toolSummary,
} from "./tool-parts.ts";

const fetchCall: ToolCallPart = {
	type: "tool-call",
	toolCallId: "c1",
	toolName: "web_fetch",
	input: { url: "https://example.com/a" },
};

const fetchResult: ToolResultPart = {
	type: "tool-result",
	toolCallId: "c1",
	toolName: "web_fetch",
	isError: false,
	output: {
		url: "https://example.com/a",
		finalUrl: "https://example.com/b",
		status: 200,
		title: "Example article",
	},
	body: { blobHash: "a".repeat(64), mediaType: "text/markdown" },
};

describe("toolSummary", () => {
	it("shows the title and final URL of a fetched page", () => {
		expect(toolSummary(fetchCall, fetchResult)).toEqual({
			title: "Example article",
			url: "https://example.com/b",
			cached: false,
			fetchedAt: null,
		});
	});

	it("shows the requested URL before the result arrives", () => {
		expect(toolSummary(fetchCall, undefined)).toEqual({
			title: null,
			url: "https://example.com/a",
			cached: false,
			fetchedAt: null,
		});
	});

	it("shows the requested URL of a failed fetch", () => {
		const failed: ToolResultPart = {
			...fetchResult,
			isError: true,
			output: {
				url: "https://example.com/a",
				error: "http_error",
				message: "HTTP 404",
				status: 404,
			},
			body: undefined,
		};
		expect(toolSummary(fetchCall, failed)).toEqual({
			title: null,
			url: "https://example.com/a",
			cached: false,
			fetchedAt: null,
		});
	});

	it("falls back to the requested URL for a page without a title", () => {
		expect(
			toolSummary(fetchCall, {
				...fetchResult,
				output: { finalUrl: "https://example.com/b", title: null },
			}),
		).toEqual({
			title: null,
			url: "https://example.com/b",
			cached: false,
			fetchedAt: null,
		});
	});

	it("reads cached and fetchedAt from the output", () => {
		const withOutput = (extra: Record<string, unknown>): ToolResultPart => ({
			...fetchResult,
			output: { finalUrl: "https://example.com/b", title: "T", ...extra },
		});
		const cachedAt = "2026-11-29T00:00:00.000Z";
		expect(
			toolSummary(fetchCall, withOutput({ cached: true, fetchedAt: cachedAt })),
		).toMatchObject({ cached: true, fetchedAt: cachedAt });
		expect(toolSummary(fetchCall, withOutput({ cached: false }))).toMatchObject(
			{ cached: false },
		);
		expect(toolSummary(fetchCall, withOutput({}))).toMatchObject({
			cached: false,
		});
		expect(
			toolSummary(fetchCall, withOutput({ cached: "true" })),
		).toMatchObject({ cached: false });
		expect(toolSummary(fetchCall, undefined)).toMatchObject({ cached: false });
	});

	it("has no summary for other tools or unreadable input", () => {
		expect(
			toolSummary(
				{ ...fetchCall, toolName: "other", input: { url: "https://x" } },
				undefined,
			),
		).toBeNull();
		expect(toolSummary({ ...fetchCall, input: "oops" }, undefined)).toBeNull();
	});
});

describe("toolStatus", () => {
	it("tells running, failed, aborted and complete calls apart", () => {
		expect(toolStatus(undefined, true)).toBe("running");
		expect(toolStatus(undefined, false)).toBe("aborted");
		expect(toolStatus({ ...fetchResult, isError: true }, false)).toBe("error");
		expect(toolStatus(fetchResult, true)).toBe("complete");
	});
});

describe("displayItems", () => {
	it("pairs calls with their results and hides the results", () => {
		const other: ToolCallPart = { ...fetchCall, toolCallId: "c2" };
		const orphan: ToolResultPart = { ...fetchResult, toolCallId: "c9" };
		const text = { type: "text" as const, text: "Hi" };
		expect(displayItems([fetchCall, other, fetchResult, orphan, text])).toEqual(
			[
				{ kind: "tool", call: fetchCall, result: fetchResult, index: 0 },
				{ kind: "tool", call: other, result: undefined, index: 1 },
				{ kind: "part", part: text, index: 4 },
			],
		);
	});
});

describe("blobUrl", () => {
	it("points at the blob endpoint", () => {
		expect(blobUrl("ab")).toBe("/api/blobs/ab");
	});
});
