import { describe, expect, it, vi } from "vitest";
import { ApiKeyError } from "../../config/api-key.ts";
import type { JsonObject } from "../../shared/json-value.ts";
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
): Promise<ToolResult> {
	const tool = createKagiSearchTool({
		...DEFAULT_KAGI_SEARCH_LIMITS,
		...limits,
	});
	return createToolRegistry([tool]).execute(
		{ toolName: "kagi_search", input: { query } },
		{ kagi_search: options },
		ctx,
	);
}

function sentBody(fetch: ReturnType<typeof kagi>, call = 0): unknown {
	const body = fetch.mock.calls[call]?.[1].body;
	if (body === undefined) throw new Error("No body");
	return JSON.parse(body);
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
	it("posts the query with the API key and the default limit", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
		await run(keyedContext({ fetch }), "typescript erasable syntax");

		expect(fetch).toHaveBeenCalledTimes(1);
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
			'{"query":"typescript erasable syntax","workflow":"search","limit":10}',
		);
	});

	it("sends the options that are set", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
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
			limit: 5,
			filters: { region: "jp", safe_search: false },
			lens_id: "lens-1",
		});
		expect(sentBody(fetch, 1)).toEqual({
			query: "q",
			workflow: "search",
			limit: 10,
			filters: { region: "us" },
		});
		expect(sentBody(fetch, 2)).toEqual({
			query: "q",
			workflow: "search",
			limit: 10,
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
		const ctx = keyedContext({ fetch: kagi(json(SEARCH_RESPONSE)) });
		const result = await run(ctx, "example");

		expect(result.isError).toBeUndefined();
		expect(result.output).toEqual({
			query: "example",
			results: 2,
			cached: false,
			fetchedAt: "2026-01-02T03:04:05.000Z",
			relatedSearches: ["related one", "related two"],
		});
		expect(result.body?.mediaType).toBe("text/markdown; charset=utf-8");
		expect(bodyText(ctx, result)).toBe(
			[
				"1. First result",
				"   URL: https://example.com/a",
				"   Date: 2026-01-01",
				"   The first snippet.",
				"",
				"2. Second result",
				"   URL: https://example.org/b",
			].join("\n"),
		);
		expect(result.raw?.mediaType).toBe("application/json");
		expect(JSON.parse(ctx.blobText(result.raw?.blobHash ?? ""))).toEqual(
			SEARCH_RESPONSE,
		);
	});

	it("says so when nothing is found", async () => {
		for (const data of [{ search: [] }, {}]) {
			const ctx = keyedContext({ fetch: kagi(json({ meta: {}, data })) });
			const result = await run(ctx, "nothing here");
			expect(result.isError).toBeUndefined();
			expect(result.output).toEqual({
				query: "nothing here",
				results: 0,
				cached: false,
				fetchedAt: "2026-01-02T03:04:05.000Z",
			});
			expect(bodyText(ctx, result)).toBe(
				'No results found for "nothing here".',
			);
		}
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
		const result = await run(ctx, "q");
		expect(result.output).toMatchObject({ results: 1 });
		expect(bodyText(ctx, result)).toContain("1. Kept");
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
		const fetch = kagi(json(SEARCH_RESPONSE));
		const { ctx, advance } = clockContext(fetch);
		const first = await run(ctx, "example");
		advance(3599);
		const second = await run(ctx, "example");

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(second.output).toEqual({
			query: "example",
			results: 2,
			cached: true,
			fetchedAt: "2026-01-02T03:04:05.000Z",
			relatedSearches: ["related one", "related two"],
		});
		expect(second.raw).toEqual(first.raw);
		expect(bodyText(ctx, second)).toBe(bodyText(ctx, first));
	});

	it("fetches again for other options or after cacheMaxAge seconds", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
		const { ctx, advance } = clockContext(fetch);
		await run(ctx, "example");
		await run(ctx, "example", { limit: 3 });
		await run(ctx, "other");
		expect(fetch).toHaveBeenCalledTimes(3);

		advance(3600);
		expect((await run(ctx, "example")).output).toMatchObject({
			cached: false,
		});
		expect(fetch).toHaveBeenCalledTimes(4);

		advance(10);
		expect(
			(await run(ctx, "example", { cacheMaxAge: 5 })).output,
		).toMatchObject({ cached: false });
		expect(fetch).toHaveBeenCalledTimes(5);
	});

	it("neither reads nor writes the cache with cacheMaxAge 0", async () => {
		const fetch = kagi(json(SEARCH_RESPONSE));
		const { ctx } = clockContext(fetch);
		await run(ctx, "example", { cacheMaxAge: 0 });
		expect(ctx.caches.get("kagi_search")).toBeUndefined();
		await run(ctx, "example");
		const result = await run(ctx, "example", { cacheMaxAge: 0 });
		expect(result.output).toMatchObject({ cached: false });
		expect(fetch).toHaveBeenCalledTimes(3);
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
		const fetch = kagi(json(SEARCH_RESPONSE));
		const { ctx } = clockContext(fetch);
		await run(ctx, "example");
		ctx.blobs.clear();
		expect((await run(ctx, "example")).output).toMatchObject({
			cached: false,
		});
		expect(fetch).toHaveBeenCalledTimes(2);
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
