import { citeMarker, type JsonObject } from "@caw/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiKeyError, ApiKeyResolver } from "../../config/api-key.ts";
import { createToolRegistry, optionsJsonSchema } from "../registry.ts";
import { type TestToolContext, testToolContext } from "../test-helpers.ts";
import type { ToolFetch, ToolFetchInit, ToolResult } from "../types.ts";
import { BlockedAddressError } from "../web-fetch/guarded-fetch.ts";
import {
	createKagiSearchTool,
	DEFAULT_KAGI_SEARCH_LIMITS,
	KAGI_SEARCH_DEFAULT_CACHE_MAX_AGE,
	KAGI_SEARCH_DEFAULT_LIMIT,
	KAGI_SEARCH_URL,
	type KagiSearchLimits,
} from "./kagi-search.ts";

const API_KEY = "kagi-secret-key-value";

const SEARCH_RESPONSE = {
	meta: { trace: "t", node: "n", ms: 12 },
	data: {
		search: [
			{
				url: "https://example.com/a",
				title: "First result",
				snippet: "The first\n  snippet.",
				time: "2026-01-01T09:00:00Z",
			},
			{ url: "https://example.org/b", title: "Second result" },
		],
		related_search: [
			{ url: "https://kagi.com/search?q=x", title: "related one" },
			{ url: "https://kagi.com/search?q=y", title: "related two" },
		],
		news: [{ url: "https://news.example/c", title: "News" }],
	},
};

function json(value: unknown, status = 200) {
	return () =>
		new Response(JSON.stringify(value), {
			status,
			headers: { "content-type": "application/json" },
		});
}

// The page a request body asks for.
function pageOf(init: ToolFetchInit): number {
	const body: unknown = JSON.parse(init.body ?? "{}");
	if (typeof body === "object" && body !== null && "page" in body) {
		return Number(body.page);
	}
	return 1;
}

// Answers page n with bodies[n - 1], and the pages after them with no results.
function pages(...bodies: unknown[]) {
	return (init: ToolFetchInit) =>
		json(bodies[pageOf(init) - 1] ?? { data: { search: [] } })();
}

type Item = { url: string; title: string; snippet?: string; time?: string };

// Results numbered from `from` to `to`, both included.
function items(from: number, to: number): Item[] {
	return Array.from({ length: to - from + 1 }, (_, i) => ({
		url: `https://example.com/${from + i}`,
		title: `Result ${from + i}`,
	}));
}

function searchPage(results: Item[], related: string[] = []) {
	return {
		data: {
			search: results,
			related_search: related.map((title) => ({
				url: `https://kagi.com/search?q=${title}`,
				title,
			})),
		},
	};
}

function kagi(respond: (init: ToolFetchInit) => Response | Promise<Response>) {
	return vi.fn<ToolFetch>(async (url, init) => {
		if (url !== KAGI_SEARCH_URL) throw new Error(`Unexpected fetch: ${url}`);
		return respond(init);
	});
}

function keyedContext(
	overrides: Parameters<typeof testToolContext>[0] = {},
): TestToolContext {
	return testToolContext({
		apiKey: async (tool) => (tool === "kagi_search" ? API_KEY : undefined),
		...overrides,
	});
}

async function run(
	ctx: TestToolContext,
	query: string,
	options: JsonObject = {},
	limits: Partial<KagiSearchLimits> = {},
	offset?: number,
): Promise<ToolResult> {
	const tool = createKagiSearchTool({
		...DEFAULT_KAGI_SEARCH_LIMITS,
		...limits,
	});
	return createToolRegistry([tool]).execute(
		{
			toolName: "kagi_search",
			input: offset === undefined ? { query } : { query, offset },
		},
		{ kagi_search: options },
		ctx,
	);
}

function sentBody(fetch: ReturnType<typeof kagi>, call = 0): unknown {
	const body = fetch.mock.calls[call]?.[1].body;
	if (body === undefined) throw new Error("No body");
	return JSON.parse(body);
}

function sentPages(fetch: ReturnType<typeof kagi>): number[] {
	return fetch.mock.calls.map(([, init]) => pageOf(init));
}

// The numbers and URLs of the listed results.
function listed(text: string): string[] {
	return [
		...text.matchAll(
			/^(\d+)\. .* {2}\n +Citation Marker: .* {2}\n +URL: <(\S+)>(?: {2})?$/gm,
		),
	].map((match) => `${match[1]} ${match[2]}`);
}

function markerLine(index: number): string {
	return `Citation Marker: ${citeMarker([`turn0search${index}`])}`;
}

function bodyText(ctx: TestToolContext, result: ToolResult): string {
	if (result.body === undefined) throw new Error("No body");
	return ctx.blobText(result.body.blobHash);
}

// Everything a result exposes: its output and the blobs it refers to.
function exposed(ctx: TestToolContext, result: ToolResult): string {
	return [
		JSON.stringify(result.output),
		result.body === undefined ? "" : ctx.blobText(result.body.blobHash),
		result.raw === undefined ? "" : ctx.blobText(result.raw.blobHash),
	].join("\n");
}

describe("kagi_search options", () => {
	it("describes each option and gives the defaults in the JSON Schema", () => {
		const schema = optionsJsonSchema(createKagiSearchTool());
		const described = { description: expect.any(String) };
		expect(schema).toMatchObject({
			type: "object",
			properties: {
				limit: {
					...described,
					type: "integer",
					default: KAGI_SEARCH_DEFAULT_LIMIT,
				},
				region: { ...described, type: "string" },
				safeSearch: { ...described, type: "boolean" },
				lensId: { ...described, type: "string" },
				cacheMaxAge: {
					type: "integer",
					default: KAGI_SEARCH_DEFAULT_CACHE_MAX_AGE,
					description: expect.stringContaining("seconds"),
				},
			},
			additionalProperties: false,
		});
		expect(schema).not.toHaveProperty("required");
	});
});

describe("kagi_search request", () => {
	it("posts the query with the API key, without limit, and no page for the first page", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		await run(keyedContext({ fetch }), "typescript erasable syntax");

		expect(fetch).toHaveBeenCalledTimes(2);
		const [url, init] = fetch.mock.calls[0] ?? [];
		expect(url).toBe("https://kagi.com/api/v1/search");
		expect(init?.method).toBe("POST");
		expect(init?.redirect).toBe("manual");
		expect(init?.headers).toEqual({
			authorization: `Bearer ${API_KEY}`,
			"content-type": "application/json",
			accept: "application/json",
		});
		expect(init?.body).toBe(
			'{"query":"typescript erasable syntax","workflow":"search"}',
		);
		expect(fetch.mock.calls[1]?.[1].body).toBe(
			'{"query":"typescript erasable syntax","workflow":"search","page":2}',
		);
	});

	it("sends the options that are set", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		const ctx = keyedContext({ fetch });
		await run(ctx, "q", {
			limit: 5,
			region: "jp",
			safeSearch: false,
			lensId: "lens-1",
		});
		await run(ctx, "q", { region: "us", cacheMaxAge: 0 });
		await run(ctx, "q", { safeSearch: true, cacheMaxAge: 0 });

		expect(sentBody(fetch, 0)).toEqual({
			query: "q",
			workflow: "search",
			filters: { region: "jp", safe_search: false },
			lens_id: "lens-1",
		});
		expect(sentBody(fetch, 1)).toEqual({
			query: "q",
			workflow: "search",
			filters: { region: "jp", safe_search: false },
			lens_id: "lens-1",
			page: 2,
		});
		expect(sentBody(fetch, 2)).toEqual({
			query: "q",
			workflow: "search",
			filters: { region: "us" },
		});
		expect(sentBody(fetch, 4)).toEqual({
			query: "q",
			workflow: "search",
			filters: { safe_search: true },
		});
	});

	it("rejects an empty query", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
		const result = await run(keyedContext({ fetch }), "  ");
		expect(result).toMatchObject({
			isError: true,
			output: { error: "invalid_input" },
		});
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("kagi_search results", () => {
	it("returns the search results as Markdown and keeps the raw response", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		const ctx = keyedContext({ fetch });
		const result = await run(ctx, "example", { limit: 2 });

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(result.isError).toBeUndefined();
		expect(result.output).toEqual({
			query: "example",
			offset: 0,
			results: 2,
			nextOffset: 2,
			cached: false,
			fetchedAt: "2026-01-02T03:04:05.000Z",
			relatedSearches: ["related one", "related two"],
		});
		expect(result.body?.mediaType).toBe("text/markdown; charset=utf-8");
		expect(bodyText(ctx, result)).toBe(
			[
				"1. **First result**  ",
				`   ${markerLine(0)}  `,
				"   URL: <https://example.com/a>  ",
				"   Date: 2026-01-01  ",
				"   The first snippet.",
				"",
				"2. **Second result**  ",
				`   ${markerLine(1)}  `,
				"   URL: <https://example.org/b>",
				"",
				"[More results may be available. To read them, call kagi_search again with the same query and offset: 2.]",
			].join("\n"),
		);
		expect(result.sources).toEqual([
			{
				sourceId: "turn0search0",
				url: "https://example.com/a",
				title: "First result",
				snippet: "The first snippet.",
				publishedAt: Date.parse("2026-01-01T09:00:00Z"),
			},
			{
				sourceId: "turn0search1",
				url: "https://example.org/b",
				title: "Second result",
			},
		]);
		expect(result.raw?.mediaType).toBe("application/json");
		expect(JSON.parse(ctx.blobText(result.raw?.blobHash ?? ""))).toEqual(
			SEARCH_RESPONSE,
		);
	});

	it("numbers the sources from 0 in every call", async () => {
		const ctx = keyedContext({ fetch: kagi(pages(searchPage(items(1, 4)))) });
		const result = await run(ctx, "q", { limit: 2 }, {}, 2);
		expect(bodyText(ctx, result)).toContain(
			`3. **Result 3**  \n   ${markerLine(0)}  \n`,
		);
		expect(result.sources).toEqual([
			{
				sourceId: "turn0search0",
				url: "https://example.com/3",
				title: "Result 3",
			},
			{
				sourceId: "turn0search1",
				url: "https://example.com/4",
				title: "Result 4",
			},
		]);
	});

	it("escapes markup in the fields and keeps the lines in their item", async () => {
		const found = [
			...items(1, 9),
			{
				url: "https://example.com/a b/<c>",
				title: "Fares [2026] & *discounts*",
				snippet: "- 35~40 dollars",
				time: "about 2 days ago",
			},
		];
		const ctx = keyedContext({ fetch: kagi(pages(searchPage(found))) });
		const result = await run(ctx, "q");
		expect(result.sources?.[9]).toEqual({
			sourceId: "turn0search9",
			url: "https://example.com/a b/<c>",
			title: "Fares [2026] & *discounts*",
			snippet: "- 35~40 dollars",
		});
		const text = bodyText(ctx, result);
		expect(text.split("\n\n")[9]).toBe(
			[
				"10. **Fares [2026] & \\*discounts\\***  ",
				`    ${markerLine(9)}  `,
				"    URL: <https://example.com/a%20b/%3Cc%3E>  ",
				"    Date: about 2 days ago  ",
				"    \\- 35\\~40 dollars",
			].join("\n"),
		);
	});

	it("says so when nothing is found", async () => {
		for (const data of [{ search: [] }, {}]) {
			const fetch = kagi(json({ meta: {}, data }));
			const ctx = keyedContext({ fetch });
			const result = await run(ctx, "nothing here");
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(result.isError).toBeUndefined();
			expect(result.sources).toBeUndefined();
			expect(result.output).toEqual({
				query: "nothing here",
				offset: 0,
				results: 0,
				nextOffset: null,
				cached: false,
				fetchedAt: "2026-01-02T03:04:05.000Z",
			});
			expect(bodyText(ctx, result)).toBe(
				'No results found for "nothing here".',
			);
		}
	});

	it("escapes markup in the query when nothing is found", async () => {
		const ctx = keyedContext({ fetch: kagi(pages()) });
		expect(bodyText(ctx, await run(ctx, "*foo*"))).toBe(
			'No results found for "\\*foo\\*".',
		);
	});

	it("skips results without a URL or title", async () => {
		const ctx = keyedContext({
			fetch: kagi(
				json({
					data: {
						search: [
							{ title: "No URL" },
							{ url: "https://example.com/", title: "Kept" },
						],
					},
				}),
			),
		});
		// Page 2 gives the same results, so it adds none.
		const result = await run(ctx, "q");
		expect(result.output).toMatchObject({ results: 1 });
		expect(bodyText(ctx, result)).toContain("1. **Kept**");
	});
});

describe("kagi_search cache", () => {
	function clockContext(fetch: ToolFetch) {
		let time = Date.parse("2026-01-02T03:04:05.000Z");
		const ctx = keyedContext({ fetch, now: () => new Date(time) });
		return {
			ctx,
			advance(seconds: number) {
				time += seconds * 1000;
			},
		};
	}

	it("reuses the response of the same request without fetching again", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		const { ctx, advance } = clockContext(fetch);
		const first = await run(ctx, "example");
		advance(3599);
		const second = await run(ctx, "example");

		expect(sentPages(fetch)).toEqual([1, 2]);
		expect(second.output).toEqual({
			query: "example",
			offset: 0,
			results: 2,
			nextOffset: null,
			cached: true,
			fetchedAt: "2026-01-02T03:04:05.000Z",
			relatedSearches: ["related one", "related two"],
		});
		expect(second.raw).toEqual(first.raw);
		expect(bodyText(ctx, second)).toBe(bodyText(ctx, first));
	});

	it("fetches again for other options or after cacheMaxAge seconds", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		const { ctx, advance } = clockContext(fetch);
		await run(ctx, "example");
		expect(fetch).toHaveBeenCalledTimes(2);
		// The limit is not sent, so it shares the pages.
		expect((await run(ctx, "example", { limit: 3 })).output).toMatchObject({
			cached: true,
		});
		expect(fetch).toHaveBeenCalledTimes(2);
		await run(ctx, "example", { region: "jp" });
		await run(ctx, "other");
		expect(fetch).toHaveBeenCalledTimes(6);

		advance(3600);
		expect((await run(ctx, "example")).output).toMatchObject({
			cached: false,
		});
		expect(fetch).toHaveBeenCalledTimes(8);

		advance(10);
		expect(
			(await run(ctx, "example", { cacheMaxAge: 5 })).output,
		).toMatchObject({ cached: false });
		expect(fetch).toHaveBeenCalledTimes(10);
	});

	it("neither reads nor writes the cache with cacheMaxAge 0", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		const { ctx } = clockContext(fetch);
		await run(ctx, "example", { cacheMaxAge: 0 });
		expect(ctx.caches.get("kagi_search")).toBeUndefined();
		await run(ctx, "example");
		const result = await run(ctx, "example", { cacheMaxAge: 0 });
		expect(result.output).toMatchObject({ cached: false });
		expect(fetch).toHaveBeenCalledTimes(6);
	});

	it("does not cache failed searches", async () => {
		const responses = [
			json({ error: [{ code: "x", message: "bad" }] }, 400),
			() => new Response("not json", { status: 200 }),
		];
		for (const respond of responses) {
			const fetch = kagi(respond);
			const { ctx } = clockContext(fetch);
			expect((await run(ctx, "q")).isError).toBe(true);
			expect(ctx.caches.get("kagi_search")).toBeUndefined();
		}
	});

	it("fetches again when the cached blob is gone", async () => {
		const fetch = kagi(pages(SEARCH_RESPONSE));
		const { ctx } = clockContext(fetch);
		await run(ctx, "example");
		ctx.blobs.clear();
		expect((await run(ctx, "example")).output).toMatchObject({
			cached: false,
		});
		expect(fetch).toHaveBeenCalledTimes(4);
	});
});

describe("kagi_search offset", () => {
	it("returns the rest of the first page without fetching the second", async () => {
		const fetch = kagi(pages(searchPage(items(1, 32))));
		const ctx = keyedContext({ fetch });
		const first = await run(ctx, "q");
		const second = await run(ctx, "q", {}, {}, 10);

		expect(sentPages(fetch)).toEqual([1]);
		expect(first.output).toMatchObject({
			offset: 0,
			results: 10,
			nextOffset: 10,
		});
		expect(listed(bodyText(ctx, first))[0]).toBe("1 https://example.com/1");
		expect(second.output).toMatchObject({
			offset: 10,
			results: 10,
			nextOffset: 20,
			cached: true,
		});
		const text = bodyText(ctx, second);
		expect(listed(text)).toEqual(
			items(11, 20).map((item, i) => `${11 + i} ${item.url}`),
		);
		expect(text).toMatch(
			/\n\n\[More results may be available\. To read them, call kagi_search again with the same query and offset: 20\.\]$/,
		);
	});

	it("reads the next page for an offset past the first, without repeated URLs", async () => {
		const page1 = searchPage(items(1, 12));
		const page2 = searchPage(items(11, 25));
		const fetch = kagi(pages(page1, page2));
		const ctx = keyedContext({ fetch });
		const result = await run(ctx, "q", {}, {}, 10);

		expect(sentPages(fetch)).toEqual([1, 2]);
		expect(sentBody(fetch, 1)).toEqual({
			query: "q",
			workflow: "search",
			page: 2,
		});
		expect(result.output).toMatchObject({
			offset: 10,
			results: 10,
			nextOffset: 20,
		});
		expect(listed(bodyText(ctx, result))).toEqual(
			items(11, 20).map((item, i) => `${11 + i} ${item.url}`),
		);
		expect(result.raw?.mediaType).toBe("application/json");
		expect(JSON.parse(ctx.blobText(result.raw?.blobHash ?? ""))).toEqual([
			page1,
			page2,
		]);
	});

	it("stops at a page that adds no new result", async () => {
		const fetch = kagi(
			pages(searchPage(items(1, 12)), searchPage(items(5, 12))),
		);
		const ctx = keyedContext({ fetch });
		const result = await run(ctx, "q", {}, {}, 10);

		expect(sentPages(fetch)).toEqual([1, 2]);
		expect(result.output).toMatchObject({
			offset: 10,
			results: 2,
			nextOffset: null,
		});
		const text = bodyText(ctx, result);
		expect(listed(text)).toEqual([
			"11 https://example.com/11",
			"12 https://example.com/12",
		]);
		expect(text).not.toContain("More results");
	});

	it("stops after the tenth page", async () => {
		const tenPages = Array.from({ length: 11 }, (_, i) =>
			searchPage(items(2 * i + 1, 2 * i + 2)),
		);
		// The list ends at the tenth page with exactly offset + limit results.
		const exact = kagi(pages(...tenPages));
		const ctx = keyedContext({ fetch: exact });
		const result = await run(ctx, "q", {}, {}, 10);
		expect(sentPages(exact)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(result.output).toMatchObject({
			results: 10,
			nextOffset: null,
		});
		expect(bodyText(ctx, result)).not.toContain("More results");

		const short = kagi(pages(...tenPages));
		const shortResult = await run(keyedContext({ fetch: short }), "q", {
			limit: 30,
		});
		expect(sentPages(short)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(shortResult.output).toMatchObject({
			results: 20,
			nextOffset: null,
		});
	});

	it("gives a next offset when the list has more results than returned", async () => {
		const fetch = kagi(pages(searchPage(items(1, 20))));
		const result = await run(
			keyedContext({ fetch }),
			"q",
			{ limit: 20 },
			{},
			0,
		);
		expect(sentPages(fetch)).toEqual([1]);
		// Whether a second page has more is not known without reading it.
		expect(result.output).toMatchObject({ results: 20, nextOffset: 20 });
	});

	it("returns no results for an offset at or past the end", async () => {
		for (const offset of [5, 7]) {
			const fetch = kagi(pages(searchPage(items(1, 5))));
			const ctx = keyedContext({ fetch });
			const result = await run(ctx, "my query", {}, {}, offset);
			expect(result.isError).toBeUndefined();
			expect(result.output).toEqual({
				query: "my query",
				offset,
				results: 0,
				nextOffset: null,
				cached: false,
				fetchedAt: "2026-01-02T03:04:05.000Z",
			});
			expect(bodyText(ctx, result)).toBe(
				'No more results for "my query": the search returned 5 in all.',
			);
		}
	});

	it("caches each page and reports the oldest fetch time", async () => {
		const fetch = kagi(
			pages(searchPage(items(1, 12)), searchPage(items(13, 30))),
		);
		let time = Date.parse("2026-01-02T03:04:05.000Z");
		const ctx = keyedContext({ fetch, now: () => new Date(time) });
		await run(ctx, "q");
		expect(sentPages(fetch)).toEqual([1]);

		time += 60_000;
		const continued = await run(ctx, "q", {}, {}, 10);
		expect(sentPages(fetch)).toEqual([1, 2]);
		expect(continued.output).toMatchObject({
			cached: false,
			fetchedAt: "2026-01-02T03:04:05.000Z",
		});

		time += 60_000;
		const again = await run(ctx, "q", {}, {}, 10);
		expect(sentPages(fetch)).toEqual([1, 2]);
		expect(again.output).toMatchObject({
			cached: true,
			fetchedAt: "2026-01-02T03:04:05.000Z",
		});
		expect(again.raw).toEqual(continued.raw);
	});

	it("keeps the related searches only for the first results", async () => {
		const fetch = kagi(pages(searchPage(items(1, 30), ["related"])));
		const ctx = keyedContext({ fetch });
		const first = await run(ctx, "q");
		const next = await run(ctx, "q", {}, {}, 10);
		expect(first.output).toMatchObject({ relatedSearches: ["related"] });
		expect(next.output).not.toHaveProperty("relatedSearches");
	});

	it("fails the whole call when a later page fails", async () => {
		const page1 = json(searchPage(items(1, 12)));
		const fetch = kagi((init) =>
			pageOf(init) === 1
				? page1()
				: json({ error: [{ code: "x", message: "bad page" }] }, 500)(),
		);
		const result = await run(keyedContext({ fetch }), "q", {}, {}, 10);
		expect(sentPages(fetch)).toEqual([1, 2]);
		expect(result).toEqual({
			isError: true,
			output: {
				query: "q",
				error: {
					code: "http_error",
					message: "HTTP status 500: bad page",
					status: 500,
					details: [{ code: "x", message: "bad page" }],
				},
			},
		});
	});
});

describe("kagi_search errors", () => {
	it("fails with missing_api_key and explains how to set the key", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
		const result = await run(testToolContext({ fetch }), "q");
		expect(result).toEqual({
			isError: true,
			output: {
				query: "q",
				error: {
					code: "missing_api_key",
					message: expect.stringContaining("tools.kagi_search.apiKey"),
				},
			},
		});
		expect(JSON.stringify(result.output)).toContain('{ \\"secret\\":');
		expect(fetch).not.toHaveBeenCalled();
	});

	it("keeps a key with a line break out of the result", async () => {
		const resolver = new ApiKeyResolver({
			readSecret: () => undefined,
			env: { KAGI_API_KEY: "kagi-first\nsecond-memo" },
		});
		// Refuses a header value as fetch does, quoting it in the message.
		const fetch = vi.fn<ToolFetch>(async (_url, init) => {
			new Headers(init?.headers);
			return json(SEARCH_RESPONSE)();
		});
		const ctx = testToolContext({
			fetch,
			apiKey: () => resolver.resolve({ env: "KAGI_API_KEY" }),
		});
		const result = await run(ctx, "q");
		expect(result).toMatchObject({
			isError: true,
			output: { error: { code: "api_key_error" } },
		});
		const bodies = [...ctx.blobs.keys()].map((hash) => ctx.blobText(hash));
		const stored = JSON.stringify({ result, bodies });
		expect(stored).not.toContain("kagi-first");
		expect(stored).not.toContain("second-memo");
	});

	it("fails with api_key_error when the key cannot be resolved", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
		const ctx = testToolContext({
			fetch,
			apiKey: async () => {
				throw new ApiKeyError(
					"env-not-set",
					"Environment variable KAGI_API_KEY is not set",
				);
			},
		});
		const result = await run(ctx, "q");
		expect(result).toEqual({
			isError: true,
			output: {
				query: "q",
				error: {
					code: "api_key_error",
					message: expect.stringContaining(
						"Environment variable KAGI_API_KEY is not set",
					),
				},
			},
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("fails with authentication_failed on 401 and 403 and invalidates the key", async () => {
		for (const status of [401, 403]) {
			const ctx = keyedContext({
				fetch: kagi(() => new Response("Unauthorized", { status })),
			});
			const result = await run(ctx, "q");
			expect(result).toEqual({
				isError: true,
				output: {
					query: "q",
					error: {
						code: "authentication_failed",
						message: `Kagi rejected the API key (HTTP status ${status})`,
						status,
					},
				},
			});
			expect(ctx.invalidatedApiKeys).toEqual(["kagi_search"]);
		}
	});

	it("reports Kagi's error details with http_error", async () => {
		const ctx = keyedContext({
			fetch: kagi(
				json(
					{
						meta: { trace: "t" },
						data: null,
						error: [
							{
								code: "invalid_param",
								url: "https://kagi.com/api/docs",
								message: "limit is out of range",
								location: "body.limit",
							},
						],
					},
					400,
				),
			),
		});
		const result = await run(ctx, "q");
		expect(result).toEqual({
			isError: true,
			output: {
				query: "q",
				error: {
					code: "http_error",
					message: "HTTP status 400: limit is out of range",
					status: 400,
					details: [
						{ code: "invalid_param", message: "limit is out of range" },
					],
				},
			},
		});
		expect(ctx.invalidatedApiKeys).toEqual([]);
	});

	it("fails with http_error on other statuses, whatever the body", async () => {
		const responses: [number, () => Response][] = [
			[429, () => new Response("Too Many Requests", { status: 429 })],
			[500, json({ error: "oops" }, 500)],
			[
				302,
				() =>
					new Response(null, {
						status: 302,
						headers: { location: "https://kagi.com/signin" },
					}),
			],
		];
		for (const [status, respond] of responses) {
			const fetch = kagi(respond);
			const result = await run(keyedContext({ fetch }), "q");
			expect(result).toEqual({
				isError: true,
				output: {
					query: "q",
					error: {
						code: "http_error",
						message: `HTTP status ${status}`,
						status,
					},
				},
			});
			expect(fetch).toHaveBeenCalledTimes(1);
		}
	});

	it("fails with invalid_response when a 200 body is not a search result", async () => {
		const bodies = [
			"not json",
			"null",
			'{"data":null}',
			'{"data":{"search":1}}',
		];
		for (const body of bodies) {
			const ctx = keyedContext({
				fetch: kagi(() => new Response(body, { status: 200 })),
			});
			const result = await run(ctx, "q");
			expect(result.isError, body).toBe(true);
			expect(result.output, body).toEqual({
				query: "q",
				error: {
					code: "invalid_response",
					message: "The response is not a Kagi search result",
					status: 200,
				},
			});
			expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe(body);
		}
	});

	it("fails with too_large when the body exceeds the limit", async () => {
		const big = JSON.stringify({ data: { search: [] }, pad: "x".repeat(100) });
		const headerSets: Record<string, string>[] = [
			{},
			{ "content-length": String(big.length) },
		];
		for (const headers of headerSets) {
			const ctx = keyedContext({
				fetch: kagi(() => new Response(big, { status: 200, headers })),
			});
			const result = await run(ctx, "q", {}, { maxBytes: 50 });
			expect(result.output).toEqual({
				query: "q",
				error: {
					code: "too_large",
					message: "The response body exceeds 50 bytes",
					status: 200,
				},
			});
		}
	});

	it("times out while waiting for the response", async () => {
		const ctx = keyedContext({
			fetch: kagi(
				(init) =>
					new Promise((_resolve, reject) => {
						init.signal.addEventListener("abort", () =>
							reject(init.signal.reason),
						);
					}),
			),
		});
		const result = await run(ctx, "q", {}, { timeoutMs: 20 });
		expect(result).toEqual({
			isError: true,
			output: {
				query: "q",
				error: {
					code: "timeout",
					message: "No complete response within 0.02 seconds",
				},
			},
		});
	});

	it("reports network errors and blocked addresses", async () => {
		const network = await run(
			keyedContext({
				fetch: kagi(() => {
					throw new TypeError("fetch failed", {
						cause: new Error("getaddrinfo ENOTFOUND kagi.com"),
					});
				}),
			}),
			"q",
		);
		expect(network.output).toEqual({
			query: "q",
			error: {
				code: "network_error",
				message: "fetch failed: getaddrinfo ENOTFOUND kagi.com",
			},
		});

		const blocked = await run(
			keyedContext({
				fetch: kagi(() => {
					throw new TypeError("fetch failed", {
						cause: new BlockedAddressError("kagi.com", "10.0.0.1"),
					});
				}),
			}),
			"q",
		);
		expect(blocked.output).toEqual({
			query: "q",
			error: {
				code: "blocked_address",
				message: "Blocked address: kagi.com resolves to 10.0.0.1",
			},
		});
	});

	it("rethrows when the call is aborted", async () => {
		const pending = (init: ToolFetchInit) =>
			new Promise<Response>((_resolve, reject) => {
				init.signal.addEventListener("abort", () => reject(init.signal.reason));
			});
		// Aborted while the key is resolved, then while waiting for Kagi.
		for (const whileFetching of [false, true]) {
			const controller = new AbortController();
			const fetch = kagi(pending);
			const promise = run(
				keyedContext({ signal: controller.signal, fetch }),
				"q",
			);
			if (whileFetching)
				await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
			controller.abort();
			await expect(promise).rejects.toMatchObject({ name: "AbortError" });
			expect(fetch).toHaveBeenCalledTimes(whileFetching ? 1 : 0);
		}
	});
});

describe("kagi_search API key", () => {
	it("never exposes the API key in results", async () => {
		const responses = [
			json(SEARCH_RESPONSE),
			json({ data: { search: [] } }),
			() => new Response("Unauthorized", { status: 401 }),
			json({ error: [{ code: "bad", message: "bad request" }] }, 400),
			() => new Response("not json", { status: 200 }),
			() => {
				throw new TypeError("fetch failed");
			},
		];
		for (const respond of responses) {
			const ctx = keyedContext({ fetch: kagi(respond) });
			const fresh = await run(ctx, "q");
			const cached = await run(ctx, "q");
			for (const result of [fresh, cached]) {
				expect(exposed(ctx, result)).not.toContain(API_KEY);
			}
			for (const blob of ctx.blobs.values()) {
				expect(new TextDecoder().decode(blob.data)).not.toContain(API_KEY);
			}
			for (const entries of ctx.caches.values()) {
				expect(JSON.stringify([...entries])).not.toContain(API_KEY);
			}
		}
	});
});
