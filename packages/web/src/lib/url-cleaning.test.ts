import { describe, expect, it } from "vitest";
import { cleanUrl, cleanUrlsInText } from "./url-cleaning.ts";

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

describe("cleanUrlsInText", () => {
	it("cleans URLs inside text", () => {
		expect(
			cleanUrlsInText("see https://example.com/a?utm_source=x and more"),
		).toEqual({ text: "see https://example.com/a and more", changed: true });
	});

	it("handles Markdown links and parentheses", () => {
		expect(
			cleanUrlsInText("[t](https://example.com/a?utm_source=x) done").text,
		).toBe("[t](https://example.com/a) done");
		expect(cleanUrlsInText("(https://example.com/a?utm_source=x)").text).toBe(
			"(https://example.com/a)",
		);
		expect(
			cleanUrlsInText("https://en.wikipedia.org/wiki/A_(b)?utm_source=x").text,
		).toBe("https://en.wikipedia.org/wiki/A_(b)");
		expect(cleanUrlsInText("https://en.wikipedia.org/wiki/A_(b)").changed).toBe(
			false,
		);
	});

	it("keeps trailing punctuation outside the URL", () => {
		expect(
			cleanUrlsInText("https://example.com/a?utm_source=x. Next").text,
		).toBe("https://example.com/a. Next");
		expect(
			cleanUrlsInText("「https://example.com/a?utm_source=x」、次").text,
		).toBe("「https://example.com/a」、次");
		expect(cleanUrlsInText("https://example.com/a?utm_source=x,").text).toBe(
			"https://example.com/a,",
		);
	});

	it("cleans both the text and the target of a Markdown link", () => {
		for (const [input, output] of [
			[
				"[https://x.com/a/status/1?s=1](https://x.com/a/status/1?s=1)",
				"[https://x.com/a/status/1](https://x.com/a/status/1)",
			],
			[
				"[https://example.com/?utm_source=a](https://example.com/?utm_source=a)",
				"[https://example.com/](https://example.com/)",
			],
			[
				"[参考 https://a.example/?utm_source=x](https://b.example/p?utm_medium=y&k=1)",
				"[参考 https://a.example/](https://b.example/p?k=1)",
			],
			[
				"https://en.wikipedia.org/wiki/Foo_(bar)?utm_source=x",
				"https://en.wikipedia.org/wiki/Foo_(bar)",
			],
		] as const) {
			expect(cleanUrlsInText(input).text).toBe(output);
		}
	});

	it("reports no change when nothing is removed", () => {
		expect(cleanUrlsInText("plain text")).toEqual({
			text: "plain text",
			changed: false,
		});
		expect(cleanUrlsInText("https://example.com/a?b=1").changed).toBe(false);
	});
});
