import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../../settings.ts";
import { createToolRegistry } from "../registry.ts";
import { type TestToolContext, testToolContext } from "../test-helpers.ts";
import type { ToolFetch, ToolFetchInit, ToolResult } from "../types.ts";
import { isBlockedAddress } from "./address.ts";
import { articleHtml, JAPANESE, legacyArticleBytes } from "./fixtures.ts";
import { createGuardedFetch, type GuardedFetch } from "./guarded-fetch.ts";
import {
	createWebFetchTool,
	DEFAULT_WEB_FETCH_LIMITS,
	type WebFetchLimits,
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
): Promise<ToolResult> {
	const tool = createWebFetchTool({ ...DEFAULT_WEB_FETCH_LIMITS, ...limits });
	return createToolRegistry([tool]).execute(
		{ toolName: "web_fetch", input: { url } },
		{ web_fetch: options },
		ctx,
	);
}

function bodyText(ctx: TestToolContext, result: ToolResult): string {
	if (result.body === undefined) throw new Error("No body");
	return ctx.blobText(result.body.blobHash);
}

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
			title: "Example Article",
			byline: "By Jane Writer",
			publishedTime: "2026-01-01T00:00:00Z",
			siteName: "Example Site",
			fetchedAt: "2026-01-02T03:04:05.000Z",
			totalChars: expect.any(Number),
			truncated: false,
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

	it("truncates the body to maxChars code points", async () => {
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/": html("a😀bcdefgh", "text/plain"),
			}),
		});
		const truncated = await run(ctx, "https://example.com/", { maxChars: 4 });
		expect(truncated.output).toMatchObject({ totalChars: 9, truncated: true });
		expect(bodyText(ctx, truncated)).toBe(
			"a😀bc\n\n[Truncated: showing the first 4 of 9 characters.]",
		);
		expect(ctx.blobText(truncated.raw?.blobHash ?? "")).toBe("a😀bcdefgh");

		const whole = await run(ctx, "https://example.com/", { maxChars: 9 });
		expect(whole.output).toMatchObject({ totalChars: 9, truncated: false });
		expect(bodyText(ctx, whole)).toBe("a😀bcdefgh");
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
