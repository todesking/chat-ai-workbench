import { describe, expect, it, vi } from "vitest";
import { optionsJsonSchema } from "../registry.ts";
import { type TestToolContext, testToolContext } from "../test-helpers.ts";
import type { ToolResult } from "../types.ts";
import { pdfBytes } from "./fixtures.ts";
import {
	asObject,
	bodyText,
	html,
	type Route,
	redirect,
	routes,
	run,
} from "./test-helpers.ts";
import { createWebFetchTool } from "./web-fetch.ts";

describe("web_fetch Kagi Extract fallback", () => {
	const KEY = "kagi-test-key-5f2a9c";
	const EXTRACT_URL = "https://kagi.com/api/v1/extract";
	const enabled = { kagiExtractFallback: true };
	const markdown = "# Kagi page\n\nThe text Kagi extracted.";

	function extracted(text = markdown, url = "https://example.com/a") {
		return JSON.stringify({
			meta: { id: "m1", node: "test", ms: 10 },
			data: [{ url, markdown: text }],
		});
	}

	function json(body: string, status = 200): Route {
		return () =>
			new Response(body, {
				status,
				headers: { "content-type": "application/json" },
			});
	}

	function failing(status: number): Route {
		return () =>
			new Response("refused", {
				status,
				headers: { "content-type": "text/html" },
			});
	}

	function kagiContext(
		table: Record<string, Route>,
		overrides: Parameters<typeof testToolContext>[0] = {},
	) {
		const fetch = routes(table);
		const ctx = testToolContext({
			fetch,
			apiKey: async (tool) => (tool === "web_fetch" ? KEY : undefined),
			...overrides,
		});
		return { fetch, ctx };
	}

	function extractCalls(fetch: ReturnType<typeof routes>) {
		return fetch.mock.calls.filter(([url]) => url === EXTRACT_URL);
	}

	function kagiCacheKeys(ctx: TestToolContext): string[] {
		return [...(ctx.caches.get("web_fetch")?.keys() ?? [])].filter((key) =>
			key.startsWith("kagi-extract:"),
		);
	}

	function expectNoKey(ctx: TestToolContext, result: ToolResult) {
		expect(JSON.stringify(result)).not.toContain(KEY);
		for (const hash of ctx.blobs.keys()) {
			expect(ctx.blobText(hash)).not.toContain(KEY);
		}
	}

	it("describes the option with the API key and the charge", () => {
		const schema = asObject(optionsJsonSchema(createWebFetchTool()));
		const property = asObject(asObject(schema.properties).kagiExtractFallback);
		expect(property.description).toMatch(/tools\.web_fetch\.apiKey/);
		expect(property.description).toMatch(/charges/);
	});

	it("does not call Kagi when the option is off", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(extracted()),
		});
		await expect(run(ctx, "https://example.com/a")).resolves.toEqual({
			isError: true,
			output: {
				url: "https://example.com/a",
				error: "http_error",
				message: "HTTP status 403",
				status: 403,
			},
		});
		expect(extractCalls(fetch)).toHaveLength(0);
	});

	it.each([
		{
			name: "403",
			route: failing(403),
			fallbackFrom: {
				error: "http_error",
				message: "HTTP status 403",
				status: 403,
			},
		},
		{
			name: "503",
			route: failing(503),
			fallbackFrom: {
				error: "http_error",
				message: "HTTP status 503",
				status: 503,
			},
		},
		{
			name: "extraction_failed",
			route: html("<html><body></body></html>"),
			fallbackFrom: {
				error: "extraction_failed",
				message: "No article content could be extracted from the page",
				status: 200,
			},
		},
	])(
		"fetches the page through Kagi after $name",
		async ({ route, fallbackFrom }) => {
			const response = extracted();
			const { fetch, ctx } = kagiContext({
				"https://example.com/a#part": route,
				[EXTRACT_URL]: json(response),
			});
			const result = await run(ctx, "https://example.com/a#part", enabled);

			expect(result.isError).toBeUndefined();
			expect(result.output).toEqual({
				url: "https://example.com/a#part",
				finalUrl: "https://example.com/a",
				status: null,
				title: null,
				source: "kagi_extract",
				fallbackFrom,
				fetchedAt: "2026-01-02T03:04:05.000Z",
				totalChars: markdown.length,
				offset: 0,
				nextOffset: null,
				truncated: false,
				cached: false,
			});
			expect(bodyText(ctx, result)).toBe(markdown);
			expect(result.sources).toEqual([
				{ sourceId: "turn0url0", url: "https://example.com/a" },
			]);
			expect(result.body?.mediaType).toBe("text/markdown; charset=utf-8");
			expect(result.raw?.mediaType).toBe("application/json");
			expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe(response);

			const calls = extractCalls(fetch);
			expect(calls).toHaveLength(1);
			const init = calls[0]?.[1];
			expect(init?.method).toBe("POST");
			expect(init?.headers.authorization).toBe(`Bearer ${KEY}`);
			expect(init?.headers["content-type"]).toBe("application/json");
			expect(JSON.parse(init?.body ?? "")).toEqual({
				pages: [{ url: "https://example.com/a" }],
			});
			expectNoKey(ctx, result);
		},
	);

	it("fetches a PDF without text through Kagi", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/scan.pdf": html(
				pdfBytes({ pages: [[]] }),
				"application/pdf",
			),
			[EXTRACT_URL]: json(extracted()),
		});
		const result = await run(ctx, "https://example.com/scan.pdf", enabled);
		expect(result.output).toMatchObject({
			source: "kagi_extract",
			fallbackFrom: { error: "extraction_failed", status: 200 },
		});
		expect(bodyText(ctx, result)).toBe(markdown);
		expect(JSON.parse(extractCalls(fetch)[0]?.[1].body ?? "")).toEqual({
			pages: [{ url: "https://example.com/scan.pdf" }],
		});
	});

	it("sends the URL that failed after redirects", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/old": redirect("https://www.example.com/new"),
			"https://www.example.com/new": failing(403),
			[EXTRACT_URL]: json(extracted()),
		});
		const result = await run(ctx, "https://example.com/old", enabled);
		expect(result.output).toMatchObject({
			url: "https://example.com/old",
			finalUrl: "https://www.example.com/new",
			source: "kagi_extract",
		});
		expect(JSON.parse(extractCalls(fetch)[0]?.[1].body ?? "")).toEqual({
			pages: [{ url: "https://www.example.com/new" }],
		});
	});

	it("marks a direct result with source direct and does not call Kagi", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/a": html("plain", "text/plain"),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result.output).toMatchObject({ source: "direct", status: 200 });
		expect(extractCalls(fetch)).toHaveLength(0);
	});

	it("does not call Kagi after a 404, a blocked address, a timeout or for an http URL", async () => {
		const hang: Route = (init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener("abort", () => reject(init.signal.reason));
			});
		const { fetch, ctx } = kagiContext({
			"https://example.com/missing": failing(404),
			"https://example.com/gone": failing(410),
			"https://example.com/hang": hang,
			"http://example.com/a": failing(403),
			"https://example.com/to-http": redirect("http://example.com/a"),
			[EXTRACT_URL]: json(extracted()),
		});
		const cases = [
			["https://example.com/missing", "http_error"],
			["https://example.com/gone", "http_error"],
			["https://127.0.0.1/", "blocked_address"],
			["https://example.com/hang", "timeout"],
			["http://example.com/a", "http_error"],
			["https://example.com/to-http", "http_error"],
		];
		for (const [url, error] of cases) {
			const result = await run(ctx, url ?? "", enabled, { timeoutMs: 20 });
			expect(result).toMatchObject({ isError: true, output: { error } });
			expect(result.output).not.toHaveProperty("fallback");
		}
		expect(extractCalls(fetch)).toHaveLength(0);
	});

	it("tells that no API key is configured", async () => {
		const { fetch, ctx } = kagiContext(
			{
				"https://example.com/a": failing(403),
				[EXTRACT_URL]: json(extracted()),
			},
			{ apiKey: async () => undefined },
		);
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result).toEqual({
			isError: true,
			output: {
				url: "https://example.com/a",
				error: "http_error",
				message: "HTTP status 403",
				status: 403,
				fallback: {
					error: "missing_api_key",
					message: expect.stringContaining("tools.web_fetch.apiKey"),
				},
			},
		});
		expect(extractCalls(fetch)).toHaveLength(0);
	});

	it("invalidates the API key that Kagi rejects", async () => {
		const response = JSON.stringify({
			meta: {},
			data: null,
			error: [{ code: 1, message: "Unauthorized", url: null }],
		});
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(response, 401),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result).toMatchObject({
			isError: true,
			output: {
				error: "http_error",
				status: 403,
				fallback: {
					error: "authentication_failed",
					message: "Kagi rejected the API key (HTTP status 401): Unauthorized",
					status: 401,
				},
			},
		});
		expect(ctx.invalidatedApiKeys).toEqual(["web_fetch"]);
		expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe(response);
		expectNoKey(ctx, result);
	});

	it("reports other error statuses of Kagi as http_error", async () => {
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(
				JSON.stringify({
					data: null,
					error: [{ code: 400, message: "Only HTTPS URLs are supported" }],
				}),
				400,
			),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result.output).toMatchObject({
			fallback: {
				error: "http_error",
				message: "HTTP status 400: Only HTTPS URLs are supported",
				status: 400,
			},
		});
		expect(ctx.invalidatedApiKeys).toEqual([]);
	});

	it("fails with extraction_failed when Kagi could not extract the page", async () => {
		const response = JSON.stringify({
			meta: {},
			data: [{ url: "https://example.com/a", error: "Page fetch failed" }],
		});
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(response),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result).toMatchObject({
			isError: true,
			output: {
				error: "http_error",
				fallback: {
					error: "extraction_failed",
					message: expect.stringContaining("Page fetch failed"),
					status: 200,
				},
			},
		});
		expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe(response);
		expect(kagiCacheKeys(ctx)).toEqual([]);
	});

	it.each([
		["no Markdown", { data: [{ url: "https://example.com/a" }] }],
		["blank Markdown", { data: [{ url: "x", markdown: " \n" }] }],
		["no page", { data: [], errors: [{ code: 1, message: "Bad page" }] }],
	])("fails with extraction_failed for %s", async (_name, body) => {
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(JSON.stringify(body)),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result.output).toMatchObject({
			fallback: { error: "extraction_failed" },
		});
	});

	it("keeps the top-level errors in the message when the page has none", async () => {
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(
				JSON.stringify({
					data: [],
					errors: [{ code: 1, message: "Bad page" }],
				}),
			),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result.output).toMatchObject({
			fallback: { message: expect.stringContaining("Bad page") },
		});
	});

	it("fails with invalid_response for a body that is not a Kagi Extract result", async () => {
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: () =>
				new Response("<html>oops</html>", {
					status: 200,
					headers: { "content-type": "text/html" },
				}),
		});
		const result = await run(ctx, "https://example.com/a", enabled);
		expect(result.output).toMatchObject({
			error: "http_error",
			fallback: { error: "invalid_response", status: 200 },
		});
		expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe("<html>oops</html>");
		expectNoKey(ctx, result);
	});

	it("times Kagi apart from the direct fetch", async () => {
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: (init) =>
				new Promise((_resolve, reject) => {
					init.signal.addEventListener("abort", () =>
						reject(init.signal.reason),
					);
				}),
		});
		const result = await run(ctx, "https://example.com/a", enabled, {
			kagiTimeoutMs: 20,
		});
		expect(result.output).toMatchObject({
			error: "http_error",
			fallback: {
				error: "timeout",
				message: "No complete response within 0.02 seconds",
			},
		});
	});

	it("fails with too_large when Kagi's response exceeds maxBytes", async () => {
		const { ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(extracted("x".repeat(200))),
		});
		const result = await run(ctx, "https://example.com/a", enabled, {
			maxBytes: 100,
		});
		expect(result.output).toMatchObject({
			fallback: { error: "too_large", status: 200 },
		});
	});

	it("rethrows when the call is aborted while waiting for Kagi", async () => {
		const controller = new AbortController();
		const { ctx } = kagiContext(
			{
				"https://example.com/a": failing(403),
				[EXTRACT_URL]: (init) =>
					new Promise((_resolve, reject) => {
						setTimeout(() => controller.abort(), 0);
						init.signal.addEventListener("abort", () =>
							reject(init.signal.reason),
						);
					}),
			},
			{ signal: controller.signal },
		);
		await expect(
			run(ctx, "https://example.com/a", enabled),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("reads Kagi's page and its continuation from the cache without fetching", async () => {
		const long = `${"a".repeat(10)}\n${"b".repeat(10)}`;
		const { fetch, ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(extracted(long)),
		});
		const options = { ...enabled, maxChars: 11 };
		const first = await run(ctx, "https://example.com/a", options);
		expect(first.output).toMatchObject({
			source: "kagi_extract",
			nextOffset: 11,
			cached: false,
		});
		expect(kagiCacheKeys(ctx)).toEqual(["kagi-extract:https://example.com/a"]);
		expect(fetch).toHaveBeenCalledTimes(2);

		const rest = await run(
			ctx,
			"https://example.com/a#x",
			options,
			{},
			{
				offset: 11,
			},
		);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(rest.output).toEqual({
			url: "https://example.com/a#x",
			finalUrl: "https://example.com/a",
			status: null,
			title: null,
			source: "kagi_extract",
			fallbackFrom: {
				error: "http_error",
				message: "HTTP status 403",
				status: 403,
			},
			fetchedAt: "2026-01-02T03:04:05.000Z",
			totalChars: 21,
			offset: 11,
			nextOffset: null,
			truncated: false,
			cached: true,
		});
		expect(bodyText(ctx, rest)).toBe(
			`[Continued from character 11 of 21.]\n\n${"b".repeat(10)}`,
		);
		expect(rest.raw).toEqual(first.raw);

		await expect(
			run(ctx, "https://example.com/a", options, {}, { offset: 21 }),
		).resolves.toMatchObject({
			isError: true,
			output: {
				error: "invalid_offset",
				totalChars: 21,
				source: "kagi_extract",
			},
		});
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("does not use the API key for a cached page", async () => {
		const apiKey = vi.fn(async () => KEY);
		const { fetch, ctx } = kagiContext(
			{
				"https://example.com/a": failing(403),
				[EXTRACT_URL]: json(extracted()),
			},
			{ apiKey },
		);
		await run(ctx, "https://example.com/a", enabled);
		await expect(
			run(ctx, "https://example.com/a", enabled),
		).resolves.toMatchObject({ output: { cached: true } });
		expect(apiKey).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("uses the cached Kagi page when the cached direct page cannot be extracted", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/a": html("<html><body></body></html>"),
			[EXTRACT_URL]: json(extracted()),
		});
		await run(ctx, "https://example.com/a", enabled);
		expect(fetch).toHaveBeenCalledTimes(2);
		const second = await run(ctx, "https://example.com/a", enabled);
		expect(second.output).toMatchObject({
			source: "kagi_extract",
			cached: true,
			fallbackFrom: { error: "extraction_failed" },
		});
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("does not read Kagi's cache when the option is off", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(extracted()),
		});
		await run(ctx, "https://example.com/a", enabled);
		await expect(run(ctx, "https://example.com/a")).resolves.toMatchObject({
			isError: true,
			output: { error: "http_error" },
		});
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("neither saves nor reads Kagi's page with cacheMaxAge 0", async () => {
		const { fetch, ctx } = kagiContext({
			"https://example.com/a": failing(403),
			[EXTRACT_URL]: json(extracted()),
		});
		const options = { ...enabled, cacheMaxAge: 0 };
		await run(ctx, "https://example.com/a", options);
		expect(ctx.caches.get("web_fetch")?.size ?? 0).toBe(0);
		await run(ctx, "https://example.com/a", enabled);
		const third = await run(ctx, "https://example.com/a", options);
		expect(third.output).toMatchObject({ cached: false });
		expect(extractCalls(fetch)).toHaveLength(3);
	});

	it("calls Kagi again once the cached page is expired or its blob is gone", async () => {
		let now = Date.parse("2026-01-02T03:04:05.000Z");
		const { fetch, ctx } = kagiContext(
			{
				"https://example.com/a": failing(403),
				[EXTRACT_URL]: json(extracted()),
			},
			{ now: () => new Date(now) },
		);
		const options = { ...enabled, cacheMaxAge: 60 };
		const first = await run(ctx, "https://example.com/a", options);
		now += 60_000;
		await expect(
			run(ctx, "https://example.com/a", options),
		).resolves.toMatchObject({ output: { cached: false } });
		expect(extractCalls(fetch)).toHaveLength(2);
		ctx.blobs.delete(first.raw?.blobHash ?? "");
		await expect(
			run(ctx, "https://example.com/a", options),
		).resolves.toMatchObject({ output: { cached: false } });
		expect(extractCalls(fetch)).toHaveLength(3);
	});
});
