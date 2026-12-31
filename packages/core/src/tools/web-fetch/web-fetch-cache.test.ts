import { citeMarker } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { testToolContext } from "../test-helpers.ts";
import { articleHtml } from "./fixtures.ts";
import {
	asObject,
	bodyText,
	cacheEntries,
	html,
	type Route,
	redirect,
	routes,
	run,
} from "./test-helpers.ts";
import { WEB_FETCH_DEFAULT_CACHE_MAX_AGE } from "./web-fetch.ts";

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
		expect(second.sources).toMatchObject([{ url: "https://example.com/new" }]);
		expect([...cacheEntries(ctx).keys()]).toEqual(["https://example.com/old"]);
	});

	it("gives a cached response the source ID of the call", async () => {
		const fetch = routes({
			"https://example.com/": html("text", "text/plain"),
		});
		const ctx = testToolContext({ fetch });
		await run(ctx, "https://example.com/");
		const second = await run(
			{ ...ctx, sourceId: (kind, index) => `turn7${kind}${index}` },
			"https://example.com/",
		);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(second.output).toMatchObject({ cached: true });
		expect(ctx.blobText(second.body?.blobHash ?? "")).toBe(
			`Citation Marker: ${citeMarker(["turn7url0"])}\n\ntext`,
		);
		expect(second.sources).toEqual([
			{ sourceId: "turn7url0", url: "https://example.com/" },
		]);
		expect(JSON.stringify([...cacheEntries(ctx)])).not.toContain("url0");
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
