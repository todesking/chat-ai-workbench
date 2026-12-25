import { createServer, type Server } from "node:http";
import type { JsonObject } from "@caw/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createToolRegistry, optionsJsonSchema } from "../registry.ts";
import { type TestToolContext, testToolContext } from "../test-helpers.ts";
import type { ToolFetch, ToolFetchInit, ToolResult } from "../types.ts";
import { isBlockedAddress } from "./address.ts";
import {
	articleHtml,
	JAPANESE,
	legacyArticleBytes,
	pdfBytes,
} from "./fixtures.ts";
import { createGuardedFetch, type GuardedFetch } from "./guarded-fetch.ts";
import { DEFAULT_WEB_FETCH_LIMITS, type WebFetchLimits } from "./limits.ts";
import {
	createWebFetchTool,
	WEB_FETCH_DEFAULT_CACHE_MAX_AGE,
	WEB_FETCH_DEFAULT_MAX_CHARS,
} from "./web-fetch.ts";

type Route = (init: ToolFetchInit) => Response | Promise<Response>;

function routes(table: Record<string, Route>) {
	return vi.fn<ToolFetch>(async (url, init) => {
		const route = table[url];
		if (route === undefined) throw new Error(`Unexpected fetch: ${url}`);
		return route(init);
	});
}

function html(
	body: string | Uint8Array<ArrayBuffer>,
	contentType = "text/html",
) {
	return () =>
		new Response(body, {
			status: 200,
			headers: { "content-type": contentType },
		});
}

function redirect(location: string, status = 302) {
	return () => new Response(null, { status, headers: { location } });
}

async function run(
	ctx: TestToolContext,
	url: string,
	options: JsonObject = {},
	limits: Partial<WebFetchLimits> = {},
	input: JsonObject = {},
): Promise<ToolResult> {
	const tool = createWebFetchTool({ ...DEFAULT_WEB_FETCH_LIMITS, ...limits });
	return createToolRegistry([tool]).execute(
		{ toolName: "web_fetch", input: { url, ...input } },
		{ web_fetch: options },
		ctx,
	);
}

function asObject(value: unknown): JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("Not an object");
	}
	return { ...value };
}

function bodyText(ctx: TestToolContext, result: ToolResult): string {
	if (result.body === undefined) throw new Error("No body");
	return ctx.blobText(result.body.blobHash);
}

describe("web_fetch options", () => {
	it("describes each option and gives the defaults in the JSON Schema", () => {
		expect(optionsJsonSchema(createWebFetchTool())).toEqual({
			type: "object",
			properties: {
				maxChars: {
					type: "integer",
					default: WEB_FETCH_DEFAULT_MAX_CHARS,
					description: expect.stringContaining("characters"),
					exclusiveMinimum: 0,
					maximum: expect.any(Number),
				},
				cacheMaxAge: {
					type: "integer",
					default: WEB_FETCH_DEFAULT_CACHE_MAX_AGE,
					description: expect.stringContaining("seconds"),
					minimum: 0,
					maximum: expect.any(Number),
				},
				kagiExtractFallback: {
					type: "boolean",
					default: false,
					description: expect.stringContaining("tools.web_fetch.apiKey"),
				},
			},
			additionalProperties: false,
		});
	});
});

describe("web_fetch", { timeout: 15_000 }, () => {
	it("extracts the article of an HTML page as Markdown and keeps the raw HTML", async () => {
		const page = articleHtml();
		const fetch = routes({
			"https://example.com/posts/a": html(page, "text/html; charset=utf-8"),
		});
		const ctx = testToolContext({ fetch });
		const result = await run(ctx, "https://example.com/posts/a");

		expect(result.isError).toBeUndefined();
		expect(result.output).toEqual({
			url: "https://example.com/posts/a",
			finalUrl: "https://example.com/posts/a",
			status: 200,
			source: "direct",
			title: "Example Article",
			byline: "By Jane Writer",
			publishedTime: "2026-01-01T00:00:00Z",
			siteName: "Example Site",
			fetchedAt: "2026-01-02T03:04:05.000Z",
			totalChars: expect.any(Number),
			offset: 0,
			nextOffset: null,
			truncated: false,
			cached: false,
		});
		const markdown = bodyText(ctx, result);
		expect(markdown).toContain(
			"This paragraph is part of the main article body.",
		);
		expect(markdown).toContain("(https://example.com/related/page.html)");
		expect(markdown).not.toContain("Copyright footer text");
		expect(result.body?.mediaType).toBe("text/markdown; charset=utf-8");
		expect(result.raw?.mediaType).toBe("text/html; charset=utf-8");
		expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe(page);

		const init = fetch.mock.calls[0]?.[1];
		expect(init?.redirect).toBe("manual");
		expect(init?.headers["user-agent"]).toMatch(/^Mozilla\/5\.0/);
	});

	for (const encoding of ["shift_jis", "euc-jp"] as const) {
		it(`decodes ${encoding} pages with the charset in the header`, async () => {
			const ctx = testToolContext({
				fetch: routes({
					"https://example.jp/": html(
						legacyArticleBytes(encoding, ""),
						`text/html; charset=${encoding}`,
					),
				}),
			});
			const result = await run(ctx, "https://example.jp/");
			expect(result.output).toMatchObject({ title: JAPANESE.title });
			expect(bodyText(ctx, result)).toContain(JAPANESE.sentence);
		});

		it(`decodes ${encoding} pages with the charset only in a meta tag`, async () => {
			const ctx = testToolContext({
				fetch: routes({
					"https://example.jp/": html(
						legacyArticleBytes(encoding, `<meta charset="${encoding}">`),
					),
				}),
			});
			const result = await run(ctx, "https://example.jp/");
			expect(result.output).toMatchObject({ title: JAPANESE.title });
			expect(bodyText(ctx, result)).toContain(JAPANESE.sentence);
		});
	}

	it("returns plain text and Markdown as is", async () => {
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/a.txt": html("plain text", "text/plain"),
				"https://example.com/a.md": html("# Title\n\nbody", "text/markdown"),
			}),
		});
		const text = await run(ctx, "https://example.com/a.txt");
		expect(text.output).toMatchObject({ title: null, totalChars: 10 });
		expect(bodyText(ctx, text)).toBe("plain text");
		const markdown = await run(ctx, "https://example.com/a.md");
		expect(bodyText(ctx, markdown)).toBe("# Title\n\nbody");
	});

	it("sets the media type of the body from the kind of text", async () => {
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/a.txt": html("plain", "text/plain"),
				"https://example.com/a.md": html("# md", "text/markdown"),
			}),
		});
		const text = await run(ctx, "https://example.com/a.txt");
		expect(text.body?.mediaType).toBe("text/plain; charset=utf-8");
		const markdown = await run(ctx, "https://example.com/a.md");
		expect(markdown.body?.mediaType).toBe("text/markdown; charset=utf-8");
	});

	describe("JSON", () => {
		const json = '{"a":1,  "b": [true,null]}';

		for (const type of [
			"application/json",
			"application/json; charset=utf-8",
			"text/json",
			"application/problem+json",
			"application/ld+json",
		]) {
			it(`accepts ${type} as is`, async () => {
				const ctx = testToolContext({
					fetch: routes({ "https://example.com/j": html(json, type) }),
				});
				const result = await run(ctx, "https://example.com/j");
				expect(result.isError).toBeUndefined();
				expect(bodyText(ctx, result)).toBe(json);
				expect(result.body?.mediaType).toBe("application/json; charset=utf-8");
				expect(result.raw?.mediaType).toBe(type);
			});
		}

		it("reads JSON without a charset as UTF-8", async () => {
			const text = '{"名前":"日本語のテキスト"}';
			const ctx = testToolContext({
				fetch: routes({
					"https://example.com/j": html(
						new TextEncoder().encode(text),
						"application/json",
					),
				}),
			});
			const result = await run(ctx, "https://example.com/j");
			expect(bodyText(ctx, result)).toBe(text);
		});

		it("truncates to maxChars", async () => {
			const ctx = testToolContext({
				fetch: routes({
					"https://example.com/j": html('{"a":"bcdefgh"}', "application/json"),
				}),
			});
			const result = await run(ctx, "https://example.com/j", { maxChars: 5 });
			expect(result.output).toMatchObject({
				totalChars: 15,
				nextOffset: 5,
				truncated: true,
			});
			expect(bodyText(ctx, result)).toBe(
				'{"a":\n\n[Truncated at character 5 of 15. To read the rest, call web_fetch again with the same url and offset: 5.]',
			);
		});

		it("gives the same result from the cache", async () => {
			const fetch = routes({
				"https://example.com/j": html(json, "application/json"),
			});
			const ctx = testToolContext({ fetch });
			const first = await run(ctx, "https://example.com/j");
			const second = await run(ctx, "https://example.com/j");
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(second.output).toMatchObject({ cached: true });
			expect(bodyText(ctx, second)).toBe(json);
			expect(second.body).toEqual(first.body);
			expect(second.body?.mediaType).toBe("application/json; charset=utf-8");
		});

		it("asks for JSON in the accept header", async () => {
			const fetch = routes({
				"https://example.com/j": html(json, "application/json"),
			});
			await run(testToolContext({ fetch }), "https://example.com/j");
			expect(fetch.mock.calls[0]?.[1].headers.accept).toContain(
				"application/json;q=0.8",
			);
		});
	});

	describe("XML", () => {
		const xml = '<?xml version="1.0"?>\n<feed><title>T</title>  <e/></feed>';

		for (const type of [
			"text/xml",
			"application/xml",
			"application/rss+xml",
			"application/atom+xml; charset=utf-8",
		]) {
			it(`accepts ${type} as is`, async () => {
				const ctx = testToolContext({
					fetch: routes({ "https://example.com/x": html(xml, type) }),
				});
				const result = await run(ctx, "https://example.com/x");
				expect(result.isError).toBeUndefined();
				expect(bodyText(ctx, result)).toBe(xml);
				expect(result.body?.mediaType).toBe("application/xml; charset=utf-8");
			});
		}

		it("still extracts application/xhtml+xml as HTML", async () => {
			const ctx = testToolContext({
				fetch: routes({
					"https://example.com/x": html(
						"<html><head><title>Hi</title></head><body><article><h1>Hi</h1><p>Some text for the article body that is long enough to extract.</p></article></body></html>",
						"application/xhtml+xml",
					),
				}),
			});
			const result = await run(ctx, "https://example.com/x");
			expect(result.isError).toBeUndefined();
			expect(result.body?.mediaType).toBe("text/markdown; charset=utf-8");
		});

		it("gives the same result from the cache", async () => {
			const fetch = routes({
				"https://example.com/x": html(xml, "application/rss+xml"),
			});
			const ctx = testToolContext({ fetch });
			const first = await run(ctx, "https://example.com/x");
			const second = await run(ctx, "https://example.com/x");
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(second.output).toMatchObject({ cached: true });
			expect(bodyText(ctx, second)).toBe(xml);
			expect(second.body).toEqual(first.body);
			expect(second.body?.mediaType).toBe("application/xml; charset=utf-8");
		});

		it("asks for XML in the accept header", async () => {
			const fetch = routes({
				"https://example.com/x": html(xml, "text/xml"),
			});
			await run(testToolContext({ fetch }), "https://example.com/x");
			expect(fetch.mock.calls[0]?.[1].headers.accept).toContain(
				"application/xml;q=0.8,text/xml;q=0.8",
			);
		});
	});

	it("truncates the body to maxChars code points", async () => {
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/": html("a😀bcdefgh", "text/plain"),
			}),
		});
		const truncated = await run(ctx, "https://example.com/", { maxChars: 4 });
		expect(truncated.output).toMatchObject({
			totalChars: 9,
			offset: 0,
			nextOffset: 4,
			truncated: true,
		});
		expect(bodyText(ctx, truncated)).toBe(
			"a😀bc\n\n[Truncated at character 4 of 9. To read the rest, call web_fetch again with the same url and offset: 4.]",
		);
		expect(ctx.blobText(truncated.raw?.blobHash ?? "")).toBe("a😀bcdefgh");

		const whole = await run(ctx, "https://example.com/", { maxChars: 9 });
		expect(whole.output).toMatchObject({
			totalChars: 9,
			nextOffset: null,
			truncated: false,
		});
		expect(bodyText(ctx, whole)).toBe("a😀bcdefgh");
	});

	describe("offset", () => {
		function textSite(text: string) {
			const fetch = routes({
				"https://example.com/": html(text, "text/plain"),
			});
			return { fetch, ctx: testToolContext({ fetch }) };
		}

		function note(at: number, total: number) {
			return `[Truncated at character ${at} of ${total}. To read the rest, call web_fetch again with the same url and offset: ${at}.]`;
		}

		it("cuts after the last line break that keeps at least half of maxChars", async () => {
			const { ctx } = textSite("aaaa\nbbbb\ncccc\n");
			const result = await run(ctx, "https://example.com/", { maxChars: 8 });
			expect(result.output).toMatchObject({
				totalChars: 15,
				offset: 0,
				nextOffset: 5,
				truncated: true,
			});
			expect(bodyText(ctx, result)).toBe(`aaaa\n\n\n${note(5, 15)}`);

			const half = textSite("abc\ndefghijk");
			const atHalf = await run(half.ctx, "https://example.com/", {
				maxChars: 8,
			});
			expect(atHalf.output).toMatchObject({ nextOffset: 4 });
			expect(bodyText(half.ctx, atHalf)).toBe(`abc\n\n\n${note(4, 12)}`);
		});

		it("cuts at maxChars when the only line break is before half of it", async () => {
			const { ctx } = textSite("ab\ncdefghij");
			const result = await run(ctx, "https://example.com/", { maxChars: 8 });
			expect(result.output).toMatchObject({ nextOffset: 8, truncated: true });
			expect(bodyText(ctx, result)).toBe(`ab\ncdefg\n\n${note(8, 11)}`);
		});

		it("continues from the offset of the input to the end", async () => {
			const { ctx } = textSite("aaaa\nbbbb\ncccc\n");
			const options = { maxChars: 8 };
			const middle = await run(
				ctx,
				"https://example.com/",
				options,
				{},
				{
					offset: 5,
				},
			);
			expect(middle.output).toMatchObject({
				totalChars: 15,
				offset: 5,
				nextOffset: 10,
				truncated: true,
			});
			expect(bodyText(ctx, middle)).toBe(
				`[Continued from character 5 of 15.]\n\nbbbb\n\n\n${note(10, 15)}`,
			);

			const last = await run(
				ctx,
				"https://example.com/",
				options,
				{},
				{
					offset: 10,
				},
			);
			expect(last.output).toMatchObject({
				totalChars: 15,
				offset: 10,
				nextOffset: null,
				truncated: false,
			});
			expect(bodyText(ctx, last)).toBe(
				"[Continued from character 10 of 15.]\n\ncccc\n",
			);
		});

		it("counts positions in code points", async () => {
			const { ctx } = textSite("😀😀😀\n😀😀😀😀");
			const first = await run(ctx, "https://example.com/", { maxChars: 5 });
			expect(first.output).toMatchObject({ totalChars: 8, nextOffset: 4 });
			expect(bodyText(ctx, first)).toBe(`😀😀😀\n\n\n${note(4, 8)}`);

			const one = await run(
				ctx,
				"https://example.com/",
				{ maxChars: 1 },
				{},
				{
					offset: 2,
				},
			);
			expect(one.output).toMatchObject({ offset: 2, nextOffset: 3 });
			expect(bodyText(ctx, one)).toBe(
				`[Continued from character 2 of 8.]\n\n😀\n\n${note(3, 8)}`,
			);

			const rest = await run(
				ctx,
				"https://example.com/",
				{ maxChars: 5 },
				{},
				{
					offset: 4,
				},
			);
			expect(rest.output).toMatchObject({ nextOffset: null, truncated: false });
			expect(bodyText(ctx, rest)).toBe(
				"[Continued from character 4 of 8.]\n\n😀😀😀😀",
			);
		});

		it("fails with invalid_offset at or past the end of the text", async () => {
			const { ctx } = textSite("abc");
			for (const offset of [3, 10]) {
				const result = await run(
					ctx,
					"https://example.com/",
					{},
					{},
					{
						offset,
					},
				);
				expect(result).toMatchObject({
					isError: true,
					output: {
						url: "https://example.com/",
						error: "invalid_offset",
						message: expect.stringMatching(
							new RegExp(`${offset}\\b.*\\b3 characters`),
						),
						status: 200,
						totalChars: 3,
					},
				});
				expect(result.body).toBeUndefined();
				expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe("abc");
			}
		});

		it("returns an empty text at offset 0 but fails past it", async () => {
			const { ctx } = textSite("");
			const result = await run(ctx, "https://example.com/");
			expect(result.isError).toBeUndefined();
			expect(result.output).toMatchObject({
				totalChars: 0,
				offset: 0,
				nextOffset: null,
				truncated: false,
			});
			expect(bodyText(ctx, result)).toBe("");
			await expect(
				run(ctx, "https://example.com/", {}, {}, { offset: 1 }),
			).resolves.toMatchObject({
				isError: true,
				output: { error: "invalid_offset", totalChars: 0 },
			});
		});

		it("rejects a negative or fractional offset without fetching", async () => {
			const { ctx, fetch } = textSite("abc");
			for (const offset of [-1, 1.5]) {
				await expect(
					run(ctx, "https://example.com/", {}, {}, { offset }),
				).resolves.toMatchObject({ isError: true });
			}
			expect(fetch).not.toHaveBeenCalled();
		});

		it("reads the rest from the cache without fetching again", async () => {
			const { ctx, fetch } = textSite("abcdefgh");
			const options = { maxChars: 3 };
			const first = await run(ctx, "https://example.com/", options);
			expect(first.output).toMatchObject({ nextOffset: 3, cached: false });
			const second = await run(
				ctx,
				"https://example.com/",
				options,
				{},
				{
					offset: 3,
				},
			);
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(second.output).toMatchObject({
				offset: 3,
				nextOffset: 6,
				cached: true,
				fetchedAt: asObject(first.output).fetchedAt,
			});
			expect(bodyText(ctx, second)).toBe(
				`[Continued from character 3 of 8.]\n\ndef\n\n${note(6, 8)}`,
			);
			expect(second.raw).toEqual(first.raw);
		});
	});

	it("follows redirects up to the limit", async () => {
		const fetch = routes({
			"https://example.com/0": redirect("/1", 301),
			"https://example.com/1": redirect("https://example.com/2", 302),
			"https://example.com/2": redirect("3", 303),
			"https://example.com/3": redirect("/4", 307),
			"https://example.com/4": redirect("/5", 308),
			"https://example.com/5": html("done", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		const result = await run(ctx, "https://example.com/0");
		expect(result.output).toMatchObject({
			url: "https://example.com/0",
			finalUrl: "https://example.com/5",
		});
		expect(fetch).toHaveBeenCalledTimes(6);
	});

	it("fails after too many redirects", async () => {
		const fetch = routes(
			Object.fromEntries(
				Array.from({ length: 7 }, (_, i) => [
					`https://example.com/${i}`,
					redirect(`/${i + 1}`),
				]),
			),
		);
		const result = await run(
			testToolContext({ fetch }),
			"https://example.com/0",
		);
		expect(result).toEqual({
			isError: true,
			output: {
				url: "https://example.com/0",
				error: "too_many_redirects",
				message: "More than 5 redirects",
				status: 302,
			},
		});
		expect(fetch).toHaveBeenCalledTimes(6);
	});

	it("refuses redirects to other schemes", async () => {
		const ctx = testToolContext({
			fetch: routes({ "https://example.com/": redirect("file:///etc/passwd") }),
		});
		const result = await run(ctx, "https://example.com/");
		expect(result).toMatchObject({
			isError: true,
			output: { error: "invalid_url" },
		});
	});

	it.each([
		"http://127.0.0.1/",
		"http://localhost.:80@10.0.0.1/",
		"http://[::1]:8080/",
		"http://[::ffff:127.0.0.1]/",
		"http://[::ffff:a9fe:a9fe]/",
		"http://169.254.169.254/latest/meta-data/",
		"http://100.64.1.1/",
		"http://[fd00::1]/",
		"http://0.0.0.0/",
		"http://2130706433/",
		"http://[::7f00:1]/",
		"http://[64:ff9b::7f00:1]/",
		"http://[64:ff9b::169.254.169.254]/",
		"http://[2002:7f00:1::]/",
	])("refuses the blocked IP literal %s", async (url) => {
		const fetch = vi.fn<ToolFetch>();
		const result = await run(testToolContext({ fetch }), url);
		expect(result).toEqual({
			isError: true,
			output: { url, error: "blocked_address", message: expect.any(String) },
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("refuses a redirect from a public address to a blocked one", async () => {
		const fetch = routes({
			"https://93.184.216.34/": redirect("http://192.168.0.1/admin"),
		});
		const result = await run(
			testToolContext({ fetch }),
			"https://93.184.216.34/",
		);
		expect(result).toMatchObject({
			isError: true,
			output: { error: "blocked_address" },
		});
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("fails on a non-2xx status", async () => {
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/": () =>
					new Response("missing", {
						status: 404,
						headers: { "content-type": "text/html" },
					}),
			}),
		});
		await expect(run(ctx, "https://example.com/")).resolves.toEqual({
			isError: true,
			output: {
				url: "https://example.com/",
				error: "http_error",
				message: "HTTP status 404",
				status: 404,
			},
		});
	});

	it("fails on an unsupported content type", async () => {
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/a.png": html(new Uint8Array([1, 2]), "image/png"),
			}),
		});
		await expect(run(ctx, "https://example.com/a.png")).resolves.toEqual({
			isError: true,
			output: {
				url: "https://example.com/a.png",
				error: "unsupported_type",
				message: "Unsupported content type: image/png",
				status: 200,
			},
		});
	});

	it("fails when the body exceeds the size limit", async () => {
		const big = "x".repeat(101);
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/declared": html(big, "text/plain"),
				"https://example.com/streamed": () =>
					new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("x".repeat(60)));
								controller.enqueue(new TextEncoder().encode("x".repeat(60)));
								controller.close();
							},
						}),
						{ status: 200, headers: { "content-type": "text/plain" } },
					),
			}),
		});
		for (const url of [
			"https://example.com/declared",
			"https://example.com/streamed",
		]) {
			const result = await run(ctx, url, {}, { maxBytes: 100 });
			expect(result).toEqual({
				isError: true,
				output: {
					url,
					error: "too_large",
					message: "The response body exceeds 100 bytes",
					status: 200,
				},
			});
		}
	});

	it("times out while waiting for the response or the body", async () => {
		const hang: Route = (init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener("abort", () => reject(init.signal.reason));
			});
		const slowBody: Route = () =>
			new Response(new ReadableStream({ pull() {} }), {
				status: 200,
				headers: { "content-type": "text/plain" },
			});
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/hang": hang,
				"https://example.com/slow-body": slowBody,
			}),
		});
		for (const url of [
			"https://example.com/hang",
			"https://example.com/slow-body",
		]) {
			const result = await run(ctx, url, {}, { timeoutMs: 20 });
			expect(result).toEqual({
				isError: true,
				output: {
					url,
					error: "timeout",
					message: "No complete response within 0.02 seconds",
				},
			});
		}
	});

	it("rethrows when the call is aborted", async () => {
		const controller = new AbortController();
		const ctx = testToolContext({
			signal: controller.signal,
			fetch: async (_url, init) =>
				new Promise((_resolve, reject) => {
					init.signal.addEventListener("abort", () =>
						reject(init.signal.reason),
					);
				}),
		});
		const promise = run(ctx, "https://example.com/");
		controller.abort();
		await expect(promise).rejects.toMatchObject({ name: "AbortError" });
	});

	it("fails when no article can be extracted, keeping the raw body", async () => {
		const page = "<html><body></body></html>";
		const ctx = testToolContext({
			fetch: routes({ "https://example.com/": html(page) }),
		});
		const result = await run(ctx, "https://example.com/");
		expect(result).toMatchObject({
			isError: true,
			output: { error: "extraction_failed", status: 200 },
		});
		expect(ctx.blobText(result.raw?.blobHash ?? "")).toBe(page);
	});

	it("reports network errors", async () => {
		const ctx = testToolContext({
			fetch: async () => {
				throw new TypeError("fetch failed", {
					cause: new Error("getaddrinfo ENOTFOUND example.invalid"),
				});
			},
		});
		await expect(run(ctx, "https://example.invalid/")).resolves.toEqual({
			isError: true,
			output: {
				url: "https://example.invalid/",
				error: "network_error",
				message: "fetch failed: getaddrinfo ENOTFOUND example.invalid",
			},
		});
	});

	it("rejects inputs that are not http or https URLs", async () => {
		const result = await run(testToolContext(), "ftp://example.com/");
		expect(result).toMatchObject({
			isError: true,
			output: { error: "invalid_input" },
		});
	});
});

describe("web_fetch cache", () => {
	const start = Date.parse("2026-01-02T03:04:05.000Z");

	function clock() {
		let current = start;
		return {
			now: () => new Date(current),
			advance(seconds: number) {
				current += seconds * 1000;
			},
		};
	}

	function cacheEntries(ctx: TestToolContext) {
		return ctx.caches.get("web_fetch") ?? new Map();
	}

	it("reuses the response for the same URL without fetching again", async () => {
		const page = articleHtml();
		const fetch = routes({
			"https://example.com/posts/a": html(page, "text/html; charset=utf-8"),
		});
		const time = clock();
		const ctx = testToolContext({ fetch, now: time.now });

		const first = await run(ctx, "https://example.com/posts/a");
		expect(first.output).toMatchObject({ cached: false });
		expect(cacheEntries(ctx).get("https://example.com/posts/a")).toEqual({
			finalUrl: "https://example.com/posts/a",
			status: 200,
			contentType: "text/html; charset=utf-8",
			rawBlobHash: first.raw?.blobHash,
			fetchedAt: "2026-01-02T03:04:05.000Z",
		});

		time.advance(3600);
		const second = await run(ctx, "https://example.com/posts/a");
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(second.output).toEqual({ ...asObject(first.output), cached: true });
		expect(second.output).toMatchObject({
			finalUrl: "https://example.com/posts/a",
			status: 200,
			fetchedAt: "2026-01-02T03:04:05.000Z",
		});
		expect(second.raw).toEqual(first.raw);
		expect(second.body).toEqual(first.body);
		expect(bodyText(ctx, second)).toContain(
			"This paragraph is part of the main article body.",
		);
	});

	it("ignores the fragment of the URL and reports the requested URL", async () => {
		const fetch = routes({
			"https://example.com/a?x=1#one": html("text", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		await run(ctx, "https://example.com/a?x=1#one");
		const second = await run(ctx, "https://example.com/a?x=1#two");
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(second.output).toMatchObject({
			url: "https://example.com/a?x=1#two",
			finalUrl: "https://example.com/a?x=1#one",
			cached: true,
		});
		expect([...cacheEntries(ctx).keys()]).toEqual([
			"https://example.com/a?x=1",
		]);
	});

	it("keys a redirected response by the requested URL", async () => {
		const fetch = routes({
			"https://example.com/old": redirect("/new", 301),
			"https://example.com/new": html("moved", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		await run(ctx, "https://example.com/old");
		const second = await run(ctx, "https://example.com/old");
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(second.output).toMatchObject({
			url: "https://example.com/old",
			finalUrl: "https://example.com/new",
			cached: true,
		});
		expect([...cacheEntries(ctx).keys()]).toEqual(["https://example.com/old"]);
	});

	it("truncates a cached response with the maxChars of the call", async () => {
		const fetch = routes({
			"https://example.com/": html("abcdefgh", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		const whole = await run(ctx, "https://example.com/");
		expect(whole.output).toMatchObject({ truncated: false, cached: false });
		const truncated = await run(ctx, "https://example.com/", { maxChars: 3 });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(truncated.output).toMatchObject({
			totalChars: 8,
			truncated: true,
			cached: true,
		});
		expect(bodyText(ctx, truncated)).toBe(
			"abc\n\n[Truncated at character 3 of 8. To read the rest, call web_fetch again with the same url and offset: 3.]",
		);
	});

	it("keeps the Content-Type of the response apart from the blob's", async () => {
		const fetch = routes({
			"https://example.com/a.txt": html("# same", "text/plain"),
			"https://example.com/a.md": html("# same", "text/markdown"),
		});
		const ctx = testToolContext({ fetch });
		await run(ctx, "https://example.com/a.txt");
		await run(ctx, "https://example.com/a.md");
		const second = await run(ctx, "https://example.com/a.md");
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(second.output).toMatchObject({ cached: true });
		expect(second.raw?.mediaType).toBe("text/markdown");
	});

	it("fetches again once cacheMaxAge seconds have passed", async () => {
		const fetch = routes({
			"https://example.com/": html("text", "text/plain"),
		});
		const time = clock();
		const ctx = testToolContext({ fetch, now: time.now });
		const options = { cacheMaxAge: 60 };
		await run(ctx, "https://example.com/", options);
		time.advance(59.999);
		await expect(
			run(ctx, "https://example.com/", options),
		).resolves.toMatchObject({ output: { cached: true } });
		time.advance(0.001);
		const refetched = await run(ctx, "https://example.com/", options);
		expect(refetched.output).toMatchObject({
			cached: false,
			fetchedAt: "2026-01-02T03:05:05.000Z",
		});
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(cacheEntries(ctx).get("https://example.com/")).toMatchObject({
			fetchedAt: "2026-01-02T03:05:05.000Z",
		});
	});

	it("expires after one day by default", async () => {
		expect(WEB_FETCH_DEFAULT_CACHE_MAX_AGE).toBe(86_400);
		const fetch = routes({
			"https://example.com/": html("text", "text/plain"),
		});
		const time = clock();
		const ctx = testToolContext({ fetch, now: time.now });
		await run(ctx, "https://example.com/");
		time.advance(86_399);
		await expect(run(ctx, "https://example.com/")).resolves.toMatchObject({
			output: { cached: true },
		});
		time.advance(1);
		await expect(run(ctx, "https://example.com/")).resolves.toMatchObject({
			output: { cached: false },
		});
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("neither reads nor writes the cache with cacheMaxAge 0", async () => {
		const fetch = routes({
			"https://example.com/": html("text", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		await run(ctx, "https://example.com/", { cacheMaxAge: 0 });
		expect(cacheEntries(ctx).size).toBe(0);

		await run(ctx, "https://example.com/");
		const value = cacheEntries(ctx).get("https://example.com/");
		const uncached = await run(ctx, "https://example.com/", {
			cacheMaxAge: 0,
		});
		expect(uncached.output).toMatchObject({ cached: false });
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(cacheEntries(ctx).get("https://example.com/")).toEqual(value);
	});

	it("does not cache failed fetches", async () => {
		let calls = 0;
		const hang: Route = (init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener("abort", () => reject(init.signal.reason));
			});
		const fetch = routes({
			"https://example.com/": (init) => {
				calls++;
				if (calls === 1) {
					return new Response("down", {
						status: 503,
						headers: { "content-type": "text/plain" },
					});
				}
				if (calls === 2) return hang(init);
				return html("back", "text/plain")();
			},
		});
		const ctx = testToolContext({ fetch });
		const limits = { timeoutMs: 20 };
		for (const error of ["http_error", "timeout"]) {
			await expect(
				run(ctx, "https://example.com/", {}, limits),
			).resolves.toMatchObject({ isError: true, output: { error } });
			expect(cacheEntries(ctx).size).toBe(0);
		}
		await expect(
			run(ctx, "https://example.com/", {}, limits),
		).resolves.toMatchObject({ output: { cached: false } });
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("caches a page whose article cannot be extracted", async () => {
		const fetch = routes({
			"https://example.com/": html("<html><body></body></html>"),
		});
		const ctx = testToolContext({ fetch });
		const first = await run(ctx, "https://example.com/");
		expect(first).toMatchObject({
			isError: true,
			output: { error: "extraction_failed" },
		});
		const second = await run(ctx, "https://example.com/");
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(second).toEqual(first);
	});

	it("fetches again when the cached value is malformed or its blob is gone", async () => {
		const fetch = routes({
			"https://example.com/": html("text", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		const first = await run(ctx, "https://example.com/");

		ctx.cache.set("web_fetch", "https://example.com/", {
			finalUrl: "https://example.com/",
			status: 200,
		});
		await expect(run(ctx, "https://example.com/")).resolves.toMatchObject({
			output: { cached: false },
		});
		expect(fetch).toHaveBeenCalledTimes(2);

		ctx.blobs.delete(first.raw?.blobHash ?? "");
		await expect(run(ctx, "https://example.com/")).resolves.toMatchObject({
			output: { cached: false },
		});
		expect(fetch).toHaveBeenCalledTimes(3);
		await expect(run(ctx, "https://example.com/")).resolves.toMatchObject({
			output: { cached: true },
		});
	});
});

describe("web_fetch with the guarded fetch", () => {
	let guarded: GuardedFetch | undefined;
	let server: Server | undefined;

	afterEach(async () => {
		await guarded?.close();
		guarded = undefined;
		await new Promise<void>((resolve) => {
			if (server === undefined) resolve();
			else server.close(() => resolve());
		});
		server = undefined;
	});

	it("refuses a hostname that resolves to a blocked address", async () => {
		guarded = createGuardedFetch({
			resolve: async () => [{ address: "10.0.0.1", family: 4 }],
		});
		const result = await run(
			testToolContext({ fetch: guarded.fetch }),
			"https://internal.test/",
		);
		expect(result).toEqual({
			isError: true,
			output: {
				url: "https://internal.test/",
				error: "blocked_address",
				message: "Blocked address: internal.test resolves to 10.0.0.1",
			},
		});
	});

	it("refuses a redirect to a hostname that resolves to a blocked address", async () => {
		server = createServer((_req, res) => {
			res.writeHead(302, { location: "http://intranet.test/" }).end();
		});
		await new Promise<void>((resolve) =>
			server?.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		if (address === null || typeof address === "string") throw new Error();
		const hosts: Record<string, string> = {
			// Stands in for a public host; the test server listens on loopback.
			"public.test": "127.0.0.1",
			"intranet.test": "192.168.10.20",
		};
		guarded = createGuardedFetch({
			resolve: async (hostname) => [
				{ address: hosts[hostname] ?? "", family: 4 },
			],
			isBlocked: (ip) => ip !== "127.0.0.1" && isBlockedAddress(ip),
		});
		const url = `http://public.test:${address.port}/`;
		const result = await run(testToolContext({ fetch: guarded.fetch }), url);
		expect(result).toEqual({
			isError: true,
			output: {
				url,
				error: "blocked_address",
				message: "Blocked address: intranet.test resolves to 192.168.10.20",
			},
		});
	});
});

describe("web_fetch PDF", () => {
	const url = "https://example.com/paper.pdf";
	const paper = pdfBytes({
		pages: [
			["A Study of Things", "The abstract (in short)."],
			["Second page."],
		],
		info: {
			Title: "A Study of Things",
			Author: "Jane Writer",
			CreationDate: "D:20260102030405+09'00'",
		},
	});
	const paperText =
		"--- Page 1 ---\nA Study of Things\nThe abstract (in short).\n\n--- Page 2 ---\nSecond page.";

	function pdf(
		body: Uint8Array<ArrayBuffer> = paper,
		contentType = "application/pdf",
	) {
		return html(body, contentType);
	}

	function rawBytes(ctx: TestToolContext, result: ToolResult) {
		return ctx.blobs.get(result.raw?.blobHash ?? "")?.data;
	}

	function cacheEntries(ctx: TestToolContext) {
		return ctx.caches.get("web_fetch") ?? new Map();
	}

	it("returns the text of each page after a page line and keeps the raw PDF", async () => {
		const fetch = routes({ [url]: pdf() });
		const ctx = testToolContext({ fetch });
		const result = await run(ctx, url);

		expect(result.isError).toBeUndefined();
		expect(result.output).toEqual({
			url,
			finalUrl: url,
			status: 200,
			source: "direct",
			title: "A Study of Things",
			byline: "Jane Writer",
			publishedTime: "2026-01-01T18:04:05.000Z",
			pageCount: 2,
			fetchedAt: "2026-01-02T03:04:05.000Z",
			totalChars: paperText.length,
			offset: 0,
			nextOffset: null,
			truncated: false,
			cached: false,
		});
		expect(bodyText(ctx, result)).toBe(paperText);
		expect(result.body?.mediaType).toBe("text/plain; charset=utf-8");
		expect(result.raw?.mediaType).toBe("application/pdf");
		expect(rawBytes(ctx, result)).toEqual(paper);
		expect(fetch.mock.calls[0]?.[1].headers.accept).toContain(
			"application/pdf;q=0.8",
		);
	});

	it("extracts Japanese text in a non-embedded CJK font through the CMaps", async () => {
		const ctx = testToolContext({
			fetch: routes({
				[url]: pdf(
					pdfBytes({
						font: "japanese",
						pages: [[JAPANESE.title, JAPANESE.sentence]],
						info: { Title: JAPANESE.title },
					}),
				),
			}),
		});
		const result = await run(ctx, url);
		expect(result.output).toMatchObject({
			title: JAPANESE.title,
			pageCount: 1,
		});
		expect(bodyText(ctx, result)).toBe(
			`--- Page 1 ---\n${JAPANESE.title}\n${JAPANESE.sentence}`,
		);
	});

	it("keeps the page line of a page without text", async () => {
		const ctx = testToolContext({
			fetch: routes({ [url]: pdf(pdfBytes({ pages: [[], ["text"], []] })) }),
		});
		const result = await run(ctx, url);
		expect(result.output).toMatchObject({ title: null, pageCount: 3 });
		expect(asObject(result.output)).not.toHaveProperty("byline");
		expect(asObject(result.output)).not.toHaveProperty("publishedTime");
		expect(bodyText(ctx, result)).toBe(
			"--- Page 1 ---\n\n--- Page 2 ---\ntext\n\n--- Page 3 ---",
		);
	});

	it.each([
		"application/x-pdf",
		"application/octet-stream",
		"binary/octet-stream",
		"Application/Octet-Stream; name=paper.pdf",
	])("extracts a %s body as a PDF", async (contentType) => {
		const ctx = testToolContext({
			fetch: routes({ [url]: pdf(paper, contentType) }),
		});
		const result = await run(ctx, url);
		expect(result.output).toMatchObject({ pageCount: 2 });
		expect(bodyText(ctx, result)).toBe(paperText);
		expect(result.raw?.mediaType).toBe(contentType);
	});

	it("refuses an octet-stream body without the PDF header in its first 1024 bytes", async () => {
		const encoder = new TextEncoder();
		const fetch = routes({
			"https://example.com/data.bin": pdf(
				encoder.encode("not a pdf"),
				"application/octet-stream",
			),
			"https://example.com/late.bin": pdf(
				encoder.encode(`${"x".repeat(1020)}%PDF-1.7`),
				"application/octet-stream",
			),
		});
		const ctx = testToolContext({ fetch });
		for (const target of [
			"https://example.com/data.bin",
			"https://example.com/late.bin",
		]) {
			await expect(run(ctx, target)).resolves.toEqual({
				isError: true,
				output: {
					url: target,
					error: "unsupported_type",
					message:
						"Unsupported content type: application/octet-stream (the body is not a PDF)",
					status: 200,
				},
			});
		}
		expect(ctx.blobs.size).toBe(0);
		expect(cacheEntries(ctx).size).toBe(0);
	});

	it.each([
		[
			"a PDF without text",
			pdfBytes({ pages: [[], []] }),
			"No text could be extracted from the PDF (it may contain only images)",
		],
		[
			"a broken PDF",
			new TextEncoder().encode("%PDF-1.7\nnot really a PDF"),
			"The PDF could not be parsed",
		],
	])(
		"fails on %s, keeping and caching the raw body",
		async (_name, body, message) => {
			const fetch = routes({ [url]: pdf(body) });
			const ctx = testToolContext({ fetch });
			const result = await run(ctx, url);
			expect(result).toEqual({
				isError: true,
				output: { url, error: "extraction_failed", message, status: 200 },
				raw: { blobHash: expect.any(String), mediaType: "application/pdf" },
			});
			expect(rawBytes(ctx, result)).toEqual(body);
			await expect(run(ctx, url)).resolves.toEqual(result);
			expect(fetch).toHaveBeenCalledTimes(1);
		},
	);

	it("accepts a PDF over maxBytes up to maxPdfBytes", async () => {
		const limits = { maxBytes: 100, maxPdfBytes: paper.byteLength };
		const declared = (contentType: string) => () =>
			new Response(paper, {
				status: 200,
				headers: {
					"content-type": contentType,
					"content-length": String(paper.byteLength),
				},
			});
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/a.pdf": pdf(),
				"https://example.com/declared.pdf": declared("application/pdf"),
				"https://example.com/a.bin": declared("application/octet-stream"),
				"https://example.com/a.html": html("x".repeat(101)),
			}),
		});
		for (const target of [
			"https://example.com/a.pdf",
			"https://example.com/declared.pdf",
			"https://example.com/a.bin",
		]) {
			const result = await run(ctx, target, { cacheMaxAge: 0 }, limits);
			expect(result.output).toMatchObject({ pageCount: 2 });
		}
		await expect(
			run(ctx, "https://example.com/a.html", {}, limits),
		).resolves.toMatchObject({
			isError: true,
			output: {
				error: "too_large",
				message: "The response body exceeds 100 bytes",
			},
		});
		for (const target of [
			"https://example.com/a.pdf",
			"https://example.com/declared.pdf",
			"https://example.com/a.bin",
		]) {
			const result = await run(
				ctx,
				target,
				{ cacheMaxAge: 0 },
				{ ...limits, maxPdfBytes: paper.byteLength - 1 },
			);
			expect(result).toMatchObject({
				isError: true,
				output: {
					error: "too_large",
					message: `The response body exceeds ${paper.byteLength - 1} bytes`,
				},
			});
		}
	});

	it.each(["application/pdf", "application/octet-stream"])(
		"extracts and truncates a cached %s response again",
		async (contentType) => {
			const fetch = routes({ [url]: pdf(paper, contentType) });
			const ctx = testToolContext({ fetch });
			const first = await run(ctx, url);
			expect(cacheEntries(ctx).get(url)).toMatchObject({ contentType });

			const second = await run(ctx, url);
			expect(second.output).toEqual({
				...asObject(first.output),
				cached: true,
			});
			expect(second.body).toEqual(first.body);

			const truncated = await run(ctx, url, { maxChars: 14 });
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(truncated.output).toMatchObject({
				pageCount: 2,
				totalChars: paperText.length,
				truncated: true,
				cached: true,
			});
			expect(bodyText(ctx, truncated)).toBe(
				`--- Page 1 ---\n\n[Truncated at character 14 of ${paperText.length}. To read the rest, call web_fetch again with the same url and offset: 14.]`,
			);
			expect(truncated.raw).toEqual(first.raw);
		},
	);

	it("rethrows the reason of the call's signal when aborted while extracting", async () => {
		// Loaded beforehand so that the abort lands in the extraction rather
		// than in the first import of the module.
		await import("../../pdf.ts");
		const controller = new AbortController();
		const reason = new Error("stopped");
		const many = pdfBytes({
			pages: Array.from({ length: 500 }, (_, i) => [`Page ${i + 1}`]),
		});
		const ctx = testToolContext({
			signal: controller.signal,
			fetch: routes({ [url]: pdf(many) }),
		});
		const saveBlob = ctx.saveBlob;
		// The raw body is saved right before the extraction starts.
		ctx.saveBlob = (data, mediaType) => {
			if (mediaType === "application/pdf") {
				setTimeout(() => controller.abort(reason), 0);
			}
			return saveBlob(data, mediaType);
		};
		await expect(run(ctx, url)).rejects.toBe(reason);
	});
});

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
