import { describe, expect, it } from "vitest";
import { cleanPastedUrl, cleanUrl } from "./url-cleaning.ts";

describe("cleanUrl", () => {
	it("drops every parameter of an X post URL", () => {
		for (const [input, output] of [
			[
				"https://x.com/user/status/123?s=46&t=abc&a=1",
				"https://x.com/user/status/123",
			],
			[
				"https://twitter.com/user/status/123?s=20",
				"https://twitter.com/user/status/123",
			],
			[
				"https://mobile.x.com/user/status/123?s=20",
				"https://mobile.x.com/user/status/123",
			],
			["https://x.com/user/status/123/?s=20", "https://x.com/user/status/123/"],
			[
				"https://x.com/user/status/123?s=20#frag",
				"https://x.com/user/status/123#frag",
			],
			[
				"https://x.com/user/status/123?lang=ja",
				"https://x.com/user/status/123",
			],
		]) {
			expect(cleanUrl(input as string)).toBe(output);
		}
	});

	it("drops only s, t and a on other X paths", () => {
		expect(cleanUrl("https://x.com/user?s=20&t=1&a=2&lang=ja&q=x")).toBe(
			"https://x.com/user?lang=ja&q=x",
		);
		expect(cleanUrl("https://x.com/search?q=cats&s=1")).toBe(
			"https://x.com/search?q=cats",
		);
	});

	it("drops utm_* and keeps the others as written", () => {
		expect(
			cleanUrl(
				"https://example.com/p?b=%E3%81%82&utm_source=a&a=1+2&utm_medium=m&c",
			),
		).toBe("https://example.com/p?b=%E3%81%82&a=1+2&c");
		expect(cleanUrl("https://example.com/p?fbclid=x&gclid=y")).toBe(
			"https://example.com/p",
		);
	});

	it("removes the ? when nothing is left and keeps the fragment", () => {
		expect(cleanUrl("https://example.com/p?utm_source=a#top")).toBe(
			"https://example.com/p#top",
		);
		expect(cleanUrl("https://example.com/p?a=1&utm_source=a#top")).toBe(
			"https://example.com/p?a=1#top",
		);
	});

	it("does not apply a domain's rules to other domains", () => {
		expect(cleanUrl("https://example.com/?s=1")).toBe(
			"https://example.com/?s=1",
		);
		expect(cleanUrl("https://notx.com/user/status/1?s=1")).toBe(
			"https://notx.com/user/status/1?s=1",
		);
	});

	it("drops YouTube's si and keeps v", () => {
		expect(
			cleanUrl("https://www.youtube.com/watch?v=abc&si=xyz&t=10&list=L"),
		).toBe("https://www.youtube.com/watch?v=abc&t=10&list=L");
		expect(cleanUrl("https://youtu.be/abc?si=xyz&t=10")).toBe(
			"https://youtu.be/abc?t=10",
		);
	});

	it("drops Instagram's igsh", () => {
		expect(cleanUrl("https://www.instagram.com/p/abc/?igsh=x")).toBe(
			"https://www.instagram.com/p/abc/",
		);
	});

	it("leaves unparsable URLs alone", () => {
		expect(cleanUrl("https://")).toBe("https://");
	});
});

describe("cleanPastedUrl", () => {
	it("cleans a paste that is one URL", () => {
		expect(cleanPastedUrl("https://x.com/user/status/123?s=46&t=abc")).toBe(
			"https://x.com/user/status/123",
		);
		expect(
			cleanPastedUrl("https://en.wikipedia.org/wiki/Foo_(bar)?utm_source=x"),
		).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
	});

	it("keeps the whitespace around the URL", () => {
		expect(cleanPastedUrl("  https://example.com/a?utm_source=x\n")).toBe(
			"  https://example.com/a\n",
		);
	});

	it("leaves URLs inside text and Markdown alone", () => {
		for (const text of [
			"see https://example.com/a?utm_source=x and more",
			"[t](https://example.com/a?utm_source=x)",
			"<https://example.com/a?utm_source=x>",
			"https://example.com/a?utm_source=x https://example.com/b?utm_source=y",
			"https://example.com/a?utm_source=x\nhttps://example.com/b?utm_source=y",
		]) {
			expect(cleanPastedUrl(text)).toBeUndefined();
		}
	});

	it("returns undefined when nothing is removed", () => {
		expect(cleanPastedUrl("https://example.com/a?b=1")).toBeUndefined();
		expect(cleanPastedUrl("plain text")).toBeUndefined();
		expect(cleanPastedUrl("")).toBeUndefined();
	});
});
