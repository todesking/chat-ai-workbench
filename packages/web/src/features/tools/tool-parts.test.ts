import { describe, expect, it } from "vitest";
import {
	type ActivityItem,
	activityErrorCount,
	activityStatus,
	activitySummary,
	displayGroups,
	displayItems,
	isHttpUrl,
	isMarkdownMediaType,
	type ToolCallPart,
	type ToolResultPart,
	toolStatus,
	toolSummary,
	webSearchSources,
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
			detail: null,
			cached: false,
			fetchedAt: null,
			kagiExtract: null,
		});
	});

	it("shows the requested URL before the result arrives", () => {
		expect(toolSummary(fetchCall, undefined)).toEqual({
			title: null,
			url: "https://example.com/a",
			detail: null,
			cached: false,
			fetchedAt: null,
			kagiExtract: null,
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
			detail: null,
			cached: false,
			fetchedAt: null,
			kagiExtract: null,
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
			detail: null,
			cached: false,
			fetchedAt: null,
			kagiExtract: null,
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

	it("notes a page fetched through Kagi Extract with the direct failure", () => {
		const withOutput = (extra: Record<string, unknown>): ToolResultPart => ({
			...fetchResult,
			output: {
				url: "https://example.com/a",
				finalUrl: "https://example.com/a",
				status: null,
				title: null,
				...extra,
			},
		});
		expect(
			toolSummary(
				fetchCall,
				withOutput({
					source: "kagi_extract",
					fallbackFrom: {
						error: "http_error",
						message: "HTTP status 403",
						status: 403,
					},
				}),
			),
		).toMatchObject({
			url: "https://example.com/a",
			kagiExtract:
				"Direct fetch failed (http_error, 403); fetched through Kagi Extract",
		});
		expect(
			toolSummary(
				fetchCall,
				withOutput({
					source: "kagi_extract",
					fallbackFrom: { error: "extraction_failed", message: "x" },
				}),
			),
		).toMatchObject({
			kagiExtract:
				"Direct fetch failed (extraction_failed); fetched through Kagi Extract",
		});
		expect(
			toolSummary(fetchCall, withOutput({ source: "kagi_extract" })),
		).toMatchObject({ kagiExtract: "Fetched through Kagi Extract" });
		expect(
			toolSummary(fetchCall, withOutput({ source: "direct", title: "T" })),
		).toMatchObject({ kagiExtract: null });
		expect(toolSummary(fetchCall, undefined)).toMatchObject({
			kagiExtract: null,
		});
	});

	describe("the range a fetch read", () => {
		const callAt = (offset?: number): ToolCallPart => ({
			...fetchCall,
			input:
				offset === undefined
					? { url: "https://example.com/a" }
					: { url: "https://example.com/a", offset },
		});
		const resultWith = (
			extra: Record<string, number | boolean | null>,
		): ToolResultPart => ({
			...fetchResult,
			output: {
				finalUrl: "https://example.com/b",
				title: "Example article",
				...extra,
			},
		});
		const detail = (call: ToolCallPart, result: ToolResultPart | undefined) =>
			toolSummary(call, result)?.detail;

		it("shows the range of a continued call", () => {
			expect(
				detail(
					callAt(100_000),
					resultWith({
						offset: 100_000,
						nextOffset: 199_950,
						totalChars: 250_000,
						truncated: true,
					}),
				),
			).toBe("chars 100,000–199,950 of 250,000");
			expect(
				detail(
					callAt(199_950),
					resultWith({
						offset: 199_950,
						nextOffset: null,
						totalChars: 250_000,
						truncated: false,
					}),
				),
			).toBe("chars 199,950–250,000 of 250,000");
		});

		it("shows the range of a truncated first call", () => {
			const truncated = resultWith({
				offset: 0,
				nextOffset: 99_990,
				totalChars: 120_000,
				truncated: true,
			});
			expect(detail(callAt(), truncated)).toBe("chars 0–99,990 of 120,000");
			expect(detail(callAt(0), truncated)).toBe("chars 0–99,990 of 120,000");
		});

		it("shows nothing for a text read whole", () => {
			expect(
				detail(
					callAt(),
					resultWith({
						offset: 0,
						nextOffset: null,
						totalChars: 5_000,
						truncated: false,
					}),
				),
			).toBeNull();
		});

		it("shows nothing for a failed call", () => {
			const failed: ToolResultPart = {
				...fetchResult,
				isError: true,
				output: {
					url: "https://example.com/a",
					error: "invalid_offset",
					message: "Offset 500 is not before the end",
					status: 200,
					totalChars: 400,
				},
				body: undefined,
			};
			expect(detail(callAt(500), failed)).toBeNull();
		});

		it("shows where a running continued call starts", () => {
			expect(detail(callAt(100_000), undefined)).toBe("from char 100,000");
			expect(detail(callAt(), undefined)).toBeNull();
			expect(detail(callAt(0), undefined)).toBeNull();
		});
	});

	it("shows the query and result count of a Kagi search", () => {
		const searchCall: ToolCallPart = {
			type: "tool-call",
			toolCallId: "s1",
			toolName: "kagi_search",
			input: { query: "typescript" },
		};
		const searchResult = (
			output: ToolResultPart["output"],
			isError = false,
		): ToolResultPart => ({
			type: "tool-result",
			toolCallId: "s1",
			toolName: "kagi_search",
			isError,
			output,
		});
		expect(toolSummary(searchCall, undefined)).toEqual({
			title: "Search: typescript",
			url: null,
			detail: null,
			cached: false,
			fetchedAt: null,
			kagiExtract: null,
		});
		const fetchedAt = "2026-11-29T00:00:00.000Z";
		expect(
			toolSummary(
				searchCall,
				searchResult({
					query: "typescript",
					results: 10,
					cached: true,
					fetchedAt,
				}),
			),
		).toEqual({
			title: "Search: typescript",
			url: null,
			detail: "10 results",
			cached: true,
			fetchedAt,
			kagiExtract: null,
		});
		expect(
			toolSummary(searchCall, searchResult({ results: 1, cached: false })),
		).toMatchObject({ detail: "1 result", cached: false });
		expect(toolSummary(searchCall, searchResult({ results: 0 }))).toMatchObject(
			{ detail: "0 results" },
		);
		expect(
			toolSummary(
				searchCall,
				searchResult(
					{ query: "typescript", error: { code: "timeout", message: "x" } },
					true,
				),
			),
		).toMatchObject({ title: "Search: typescript", detail: null });
		expect(
			toolSummary({ ...searchCall, input: { query: "" } }, undefined),
		).toBeNull();
	});

	describe("range of a Kagi search", () => {
		const callAt = (offset?: number): ToolCallPart => ({
			type: "tool-call",
			toolCallId: "s2",
			toolName: "kagi_search",
			input: offset === undefined ? { query: "q" } : { query: "q", offset },
		});
		const output = (
			offset: number,
			results: number,
			nextOffset: number | null,
		): ToolResultPart => ({
			type: "tool-result",
			toolCallId: "s2",
			toolName: "kagi_search",
			isError: false,
			output: { query: "q", offset, results, nextOffset, cached: false },
		});
		const detail = (call: ToolCallPart, result: ToolResultPart | undefined) =>
			toolSummary(call, result)?.detail;

		it("shows the range of a continued call", () => {
			expect(detail(callAt(10), output(10, 10, 20))).toBe("results 11–20");
			expect(detail(callAt(1000), output(1000, 3, null))).toBe(
				"results 1,001–1,003",
			);
		});

		it("shows the range of a first call that left more to read", () => {
			expect(detail(callAt(), output(0, 10, 10))).toBe("results 1–10");
			expect(detail(callAt(0), output(0, 1, 1))).toBe("results 1–1");
		});

		it("shows the count of a first call with nothing more", () => {
			expect(detail(callAt(), output(0, 7, null))).toBe("7 results");
			expect(detail(callAt(0), output(0, 0, null))).toBe("0 results");
		});

		it("says when a continued call found no more results", () => {
			expect(detail(callAt(20), output(20, 0, null))).toBe("no more results");
		});

		it("shows nothing for a failed or running call", () => {
			const failed: ToolResultPart = {
				type: "tool-result",
				toolCallId: "s2",
				toolName: "kagi_search",
				isError: true,
				output: { query: "q", error: { code: "timeout", message: "x" } },
			};
			expect(detail(callAt(10), failed)).toBeNull();
			expect(detail(callAt(10), undefined)).toBeNull();
		});
	});

	describe("project document tools", () => {
		const result = (
			toolName: string,
			output: ToolResultPart["output"],
			isError = false,
		): ToolResultPart => ({
			type: "tool-result",
			toolCallId: "d1",
			toolName,
			isError,
			output,
		});

		it("shows the query and result count of a document search", () => {
			const call: ToolCallPart = {
				type: "tool-call",
				toolCallId: "d1",
				toolName: "search_project_documents",
				input: { query: "budget 2026" },
			};
			const hit = { documentId: "doc1", name: "Memo", offset: 0, snippet: "" };
			expect(toolSummary(call, undefined)).toEqual({
				title: "Search: budget 2026",
				url: null,
				detail: null,
				cached: false,
				fetchedAt: null,
				kagiExtract: null,
			});
			expect(
				toolSummary(
					call,
					result("search_project_documents", {
						query: "budget 2026",
						results: [hit, hit],
					}),
				),
			).toMatchObject({ title: "Search: budget 2026", detail: "2 results" });
			expect(
				toolSummary(
					call,
					result("search_project_documents", { results: [hit] }),
				),
			).toMatchObject({ detail: "1 result" });
			expect(
				toolSummary(
					call,
					result(
						"search_project_documents",
						{ query: "budget 2026", error: "invalid_input", message: "x" },
						true,
					),
				),
			).toMatchObject({ title: "Search: budget 2026", detail: null });
		});

		it("shows the document's name and the range read", () => {
			const callAt = (offset?: number): ToolCallPart => ({
				type: "tool-call",
				toolCallId: "d1",
				toolName: "read_project_document",
				input:
					offset === undefined
						? { documentId: "doc1" }
						: { documentId: "doc1", offset },
			});
			const read = (output: ToolResultPart["output"]) =>
				result("read_project_document", output);
			expect(
				toolSummary(
					callAt(),
					read({ documentId: "doc1", name: "Memo", offset: 0, totalChars: 12 }),
				),
			).toEqual({
				title: "Memo",
				url: null,
				detail: null,
				cached: false,
				fetchedAt: null,
				kagiExtract: null,
			});
			expect(
				toolSummary(
					callAt(),
					read({
						documentId: "doc1",
						name: "Memo",
						offset: 0,
						nextOffset: 100_001,
						totalChars: 250_000,
					}),
				),
			).toMatchObject({
				title: "Memo",
				detail: "chars 0–100,001 of 250,000",
			});
			expect(
				toolSummary(
					callAt(100_001),
					read({
						documentId: "doc1",
						name: "Memo",
						offset: 100_001,
						totalChars: 250_000,
					}),
				),
			).toMatchObject({ detail: "chars 100,001–250,000 of 250,000" });
		});

		it("shows the document ID until the result names the document", () => {
			const call: ToolCallPart = {
				type: "tool-call",
				toolCallId: "d1",
				toolName: "read_project_document",
				input: { documentId: "doc1", offset: 500 },
			};
			expect(toolSummary(call, undefined)).toMatchObject({
				title: "doc1",
				detail: "from char 500",
			});
			expect(
				toolSummary(
					call,
					result(
						"read_project_document",
						{ documentId: "doc1", error: "not_found", message: "x" },
						true,
					),
				),
			).toMatchObject({ title: "doc1", detail: null });
		});
	});

	describe("web_search", () => {
		const call: ToolCallPart = {
			type: "tool-call",
			toolCallId: "ws_1",
			toolName: "web_search",
			input: {},
			providerExecuted: true,
		};
		const result = (
			output: ToolResultPart["output"],
			isError = false,
		): ToolResultPart => ({
			type: "tool-result",
			toolCallId: "ws_1",
			toolName: "web_search",
			isError,
			output,
			providerExecuted: true,
		});
		const url = "https://nodejs.org/en/download";

		it("shows the queries and the number of URLs of a search", () => {
			const sources = [
				{ type: "url", url },
				{ type: "api", name: "oai-weather" },
				{ type: "url", url: "https://example.com/node" },
			];
			expect(
				toolSummary(
					call,
					result({
						action: { type: "search", query: "node", queries: ["node", "lts"] },
						sources,
					}),
				),
			).toEqual({
				title: "Search: node, lts",
				url: null,
				detail: "2 results",
				cached: false,
				fetchedAt: null,
				kagiExtract: null,
			});
			expect(
				toolSummary(
					call,
					result({
						action: { type: "search", query: "node" },
						sources: sources.slice(0, 1),
					}),
				),
			).toMatchObject({ title: "Search: node", detail: "1 result" });
			expect(
				toolSummary(
					call,
					result({ action: { type: "search", query: "node", queries: [] } }),
				),
			).toMatchObject({ title: "Search: node", detail: null });
		});

		it("shows the page opened and the text looked for in a page", () => {
			expect(
				toolSummary(call, result({ action: { type: "openPage", url } })),
			).toMatchObject({ title: `Open: ${url}`, url: null, detail: null });
			expect(
				toolSummary(
					call,
					result({ action: { type: "findInPage", url, pattern: "LTS" } }),
				),
			).toMatchObject({ title: "Find: LTS", url, detail: null });
			expect(
				toolSummary(
					call,
					result({ action: { type: "findInPage", url: null, pattern: "LTS" } }),
				),
			).toMatchObject({ title: "Find: LTS", url: null });
		});

		it("tells that it is searching only while the reply is written", () => {
			expect(toolSummary(call, undefined, true)).toMatchObject({
				title: "Searching the web",
				url: null,
				detail: null,
			});
			expect(toolSummary(call, undefined, false)).toBeNull();
		});

		it.each<[string, ToolResultPart]>([
			["a failed search", result({ status: "failed" }, true)],
			["no action", result({})],
			["text", result("oops")],
			["null", result(null)],
			["an unknown action", result({ action: { type: "click", url } })],
			["a search without a query", result({ action: { type: "search" } })],
			[
				"queries that are not text",
				result({ action: { type: "search", queries: [1, "", null] } }),
			],
			["no URL", result({ action: { type: "openPage", url: null } })],
			["a find without details", result({ action: { type: "findInPage" } })],
		])("has no summary for %s", (_, part) => {
			expect(toolSummary(call, part, true)).toBeNull();
		});

		it("has no summary for a call the provider did not run", () => {
			const own = { ...call, providerExecuted: undefined };
			const failed = result({ error: "unknown_tool", message: "x" }, true);
			expect(toolSummary(own, undefined, true)).toBeNull();
			expect(toolSummary(own, failed)).toBeNull();
		});

		it("gives the URLs found", () => {
			const sources = (output: ToolResultPart["output"]) =>
				webSearchSources(call, result(output));
			expect(
				sources({
					sources: [
						{ type: "url", url },
						{ type: "api", name: "x" },
						null,
						"https://example.com",
						{ type: "url", url: 1 },
					],
				}),
			).toEqual([url]);
			expect(sources({ sources: [] })).toEqual([]);
			expect(sources({ sources: { url } })).toBeNull();
			expect(sources({ status: "failed" })).toBeNull();
			expect(webSearchSources(call, undefined)).toBeNull();
			expect(
				webSearchSources(
					{ ...call, toolName: "other" },
					result({ sources: [{ type: "url", url }] }),
				),
			).toBeNull();
		});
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

describe("isHttpUrl", () => {
	it("takes only http and https", () => {
		expect(isHttpUrl("https://example.com/a")).toBe(true);
		expect(isHttpUrl("HTTP://example.com")).toBe(true);
		for (const url of [
			"javascript:alert(1)//https://example.com",
			"data:text/html,x",
			"//example.com",
			"/settings",
			"https:",
			"",
		]) {
			expect(isHttpUrl(url)).toBe(false);
		}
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

	it("looks up the results among the given parts", () => {
		const sent: ToolResultPart = { ...fetchResult, output: "(left out)" };
		expect(displayItems([fetchCall], [fetchCall, sent])).toEqual([
			{ kind: "tool", call: fetchCall, result: sent, index: 0 },
		]);
	});
});

describe("displayGroups", () => {
	const reasoning = (text: string) => ({ type: "reasoning" as const, text });
	const text = { type: "text" as const, text: "Hi" };
	const file = {
		type: "file" as const,
		mediaType: "image/png",
		blobHash: "d".repeat(64),
	};
	const otherCall: ToolCallPart = {
		...fetchCall,
		toolCallId: "c2",
		toolName: "lookup",
	};

	it("groups alternating reasoning and tool calls into one", () => {
		const r1 = reasoning("a");
		const r2 = reasoning("b");
		expect(
			displayGroups(displayItems([r1, fetchCall, fetchResult, r2, otherCall])),
		).toEqual([
			{
				kind: "activity",
				index: 0,
				items: [
					{ kind: "reasoning", part: r1, index: 0 },
					{ kind: "tool", call: fetchCall, result: fetchResult, index: 1 },
					{ kind: "reasoning", part: r2, index: 3 },
					{ kind: "tool", call: otherCall, result: undefined, index: 4 },
				],
			},
		]);
	});

	it("starts a new group after text and leaves text and files out", () => {
		const r1 = reasoning("a");
		const r2 = reasoning("b");
		expect(
			displayGroups(displayItems([r1, text, file, fetchCall, r2, text])),
		).toEqual([
			{
				kind: "activity",
				index: 0,
				items: [{ kind: "reasoning", part: r1, index: 0 }],
			},
			{ kind: "part", part: text, index: 1 },
			{ kind: "part", part: file, index: 2 },
			{
				kind: "activity",
				index: 3,
				items: [
					{ kind: "tool", call: fetchCall, result: undefined, index: 3 },
					{ kind: "reasoning", part: r2, index: 4 },
				],
			},
			{ kind: "part", part: text, index: 5 },
		]);
	});

	it("leaves sources out without splitting a group", () => {
		const r1 = reasoning("a");
		const source = {
			type: "source" as const,
			sourceId: "s1",
			title: "S",
		};
		expect(
			displayGroups(displayItems([r1, source, fetchCall, text, source])),
		).toEqual([
			{
				kind: "activity",
				index: 0,
				items: [
					{ kind: "reasoning", part: r1, index: 0 },
					{ kind: "tool", call: fetchCall, result: undefined, index: 2 },
				],
			},
			{ kind: "part", part: text, index: 3 },
		]);
	});

	it("starts a new group after a compaction, keeping the calls' results", () => {
		const r1 = reasoning("a");
		const compaction = {
			type: "compaction" as const,
			providerMetadata: { openai: { itemId: "cmp_1" } },
		};
		expect(
			displayGroups(displayItems([r1, fetchCall, compaction, fetchResult, r1])),
		).toEqual([
			{
				kind: "activity",
				index: 0,
				items: [
					{ kind: "reasoning", part: r1, index: 0 },
					{ kind: "tool", call: fetchCall, result: fetchResult, index: 1 },
				],
			},
			{ kind: "part", part: compaction, index: 2 },
			{
				kind: "activity",
				index: 4,
				items: [{ kind: "reasoning", part: r1, index: 4 }],
			},
		]);
	});

	it("makes a group of a single reasoning part", () => {
		const r1 = reasoning("a");
		expect(displayGroups(displayItems([text, r1]))).toEqual([
			{ kind: "part", part: text, index: 0 },
			{
				kind: "activity",
				index: 1,
				items: [{ kind: "reasoning", part: r1, index: 1 }],
			},
		]);
	});

	it("includes calls without a result", () => {
		expect(displayGroups(displayItems([fetchCall, text]))).toEqual([
			{
				kind: "activity",
				index: 0,
				items: [{ kind: "tool", call: fetchCall, result: undefined, index: 0 }],
			},
			{ kind: "part", part: text, index: 1 },
		]);
	});
});

describe("activitySummary", () => {
	it("lists reasoning and the tools with their counts in order", () => {
		const items = displayGroups(
			displayItems([
				fetchCall,
				{ type: "reasoning", text: "a" },
				{ ...fetchCall, toolCallId: "c2", toolName: "lookup" },
				{ ...fetchCall, toolCallId: "c3" },
				{ type: "reasoning", text: "b" },
			]),
		).flatMap((group) => (group.kind === "activity" ? group.items : []));
		expect(activitySummary(items)).toBe("web_fetch ×2 · Reasoning · lookup");
	});

	it("does not merge a tool named Reasoning with reasoning parts", () => {
		const items = displayGroups(
			displayItems([
				{ type: "reasoning", text: "a" },
				{ ...fetchCall, toolName: "Reasoning" },
			]),
		).flatMap((group) => (group.kind === "activity" ? group.items : []));
		expect(activitySummary(items)).toBe("Reasoning · Reasoning");
	});
});

describe("activityStatus", () => {
	const tool = (
		result: ToolResultPart | undefined,
		index: number,
	): ActivityItem => ({ kind: "tool", call: fetchCall, result, index });
	const failed = { ...fetchResult, isError: true };

	it("picks running, then error, then aborted", () => {
		expect(activityStatus([tool(failed, 0), tool(undefined, 1)], true)).toBe(
			"running",
		);
		expect(activityStatus([tool(fetchResult, 0), tool(failed, 1)], true)).toBe(
			"error",
		);
		expect(activityStatus([tool(undefined, 0), tool(failed, 1)], false)).toBe(
			"error",
		);
		expect(
			activityStatus([tool(fetchResult, 0), tool(undefined, 1)], false),
		).toBe("aborted");
	});

	it("is null when every call is complete or there are none", () => {
		expect(activityStatus([tool(fetchResult, 0)], false)).toBeNull();
		expect(
			activityStatus(
				[
					{
						kind: "reasoning",
						part: { type: "reasoning", text: "a" },
						index: 0,
					},
				],
				true,
			),
		).toBeNull();
	});
});

describe("activityErrorCount", () => {
	const tool = (
		result: ToolResultPart | undefined,
		index: number,
	): ActivityItem => ({ kind: "tool", call: fetchCall, result, index });
	const failed = { ...fetchResult, isError: true };

	it("counts the failed tool calls", () => {
		expect(
			activityErrorCount(
				[tool(failed, 0), tool(fetchResult, 1), tool(failed, 2)],
				false,
			),
		).toBe(2);
		expect(activityErrorCount([tool(fetchResult, 0)], false)).toBe(0);
	});
});

describe("isMarkdownMediaType", () => {
	it("matches text/markdown with or without parameters", () => {
		expect(isMarkdownMediaType("text/markdown")).toBe(true);
		expect(isMarkdownMediaType("text/markdown; charset=utf-8")).toBe(true);
		expect(isMarkdownMediaType("Text/Markdown ;charset=utf-8")).toBe(true);
		expect(isMarkdownMediaType("text/plain; charset=utf-8")).toBe(false);
		expect(isMarkdownMediaType("application/json; charset=utf-8")).toBe(false);
		expect(isMarkdownMediaType("text/markdownx")).toBe(false);
	});
});
