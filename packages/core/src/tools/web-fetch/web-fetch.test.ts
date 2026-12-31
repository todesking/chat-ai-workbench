import { describe, expect, it, vi } from "vitest";
import { optionsJsonSchema } from "../registry.ts";
import { testToolContext } from "../test-helpers.ts";
import type { ToolFetch } from "../types.ts";
import { articleHtml, JAPANESE, legacyArticleBytes } from "./fixtures.ts";
import {
	asObject,
	bodyText,
	html,
	type Route,
	redirect,
	routes,
	run,
} from "./test-helpers.ts";
import {
	createWebFetchTool,
	WEB_FETCH_DEFAULT_CACHE_MAX_AGE,
	WEB_FETCH_DEFAULT_MAX_CHARS,
} from "./web-fetch.ts";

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

describe("web_fetch", () => {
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

		expect(result.sources).toEqual([
			{
				sourceId: "turn0url0",
				url: "https://example.com/posts/a",
				title: "Example Article",
				attribution: "Example Site",
				publishedAt: Date.parse("2026-01-01T00:00:00Z"),
			},
		]);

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
				expect(result.sources).toBeUndefined();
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
