import { describe, expect, it } from "vitest";
import { prefetchUrlsOf } from "./prefetch-urls.ts";

const urls = (text: string, maxUrls = 10) => prefetchUrlsOf([text], maxUrls);

describe("prefetchUrlsOf", () => {
	it("takes http and https URLs in order", () => {
		expect(
			urls(
				"Summarize https://a.example/x?y=1#z and http://b.example:8080/p, please",
			),
		).toEqual(["https://a.example/x?y=1#z", "http://b.example:8080/p"]);
		expect(urls("HTTPS://C.example/")).toEqual(["HTTPS://C.example/"]);
	});

	it("ignores other schemes and URLs without a host", () => {
		expect(
			urls("ftp://a.example/ mailto:x@a.example https:// http:///"),
		).toEqual([]);
	});

	it("leaves out fenced code blocks", () => {
		const text = [
			"Read https://a.example/",
			"```sh",
			"curl https://code.example/",
			"```",
			"~~~~",
			"https://tilde.example/",
			"~~~",
			"still code https://tilde2.example/",
			"~~~~",
			"and https://b.example/",
			"   ```",
			"https://indented.example/",
			"```",
		].join("\n");
		expect(urls(text)).toEqual(["https://a.example/", "https://b.example/"]);
	});

	it("leaves out the rest of an unclosed fence", () => {
		expect(urls("https://a.example/\n```\nhttps://b.example/")).toEqual([
			"https://a.example/",
		]);
	});

	it("leaves out inline code", () => {
		expect(
			urls(
				"See `https://code.example/` and ``https://a`b.example/`` then https://a.example/",
			),
		).toEqual(["https://a.example/"]);
		// An unmatched backtick is literal text.
		expect(urls("a ` https://a.example/")).toEqual(["https://a.example/"]);
	});

	it("takes the URLs of Markdown links and autolinks", () => {
		expect(
			urls(
				'[the page](https://a.example/p) and <https://b.example/q> and [t](https://c.example/ "title")',
			),
		).toEqual([
			"https://a.example/p",
			"https://b.example/q",
			"https://c.example/",
		]);
	});

	it("separates the text of a Markdown link from its target", () => {
		expect(
			urls(
				"[https://example.com/article](https://example.com/article) を要約して",
			),
		).toEqual(["https://example.com/article"]);
		expect(urls("[参考 https://a.example/](https://b.example/p)")).toEqual([
			"https://a.example/",
			"https://b.example/p",
		]);
		expect(urls("[https://a.example/x_(y)](https://a.example/x_(y))")).toEqual([
			"https://a.example/x_(y)",
		]);
	});

	it("drops trailing punctuation and unmatched closing brackets", () => {
		expect(
			urls(
				"(https://a.example/x). See https://b.example/, https://c.example/!? 「https://d.example/」を要約して。https://e.example/。",
			),
		).toEqual([
			"https://a.example/x",
			"https://b.example/",
			"https://c.example/",
			"https://d.example/",
			"https://e.example/",
		]);
		expect(urls("**https://a.example/**")).toEqual(["https://a.example/"]);
		expect(urls("https://a.example/、https://b.example/（参考）")).toEqual([
			"https://a.example/",
			"https://b.example/",
		]);
	});

	it("keeps closing brackets that have an opening one in the URL", () => {
		expect(
			urls(
				"https://en.wikipedia.org/wiki/Foo_(bar) and [x](https://en.wikipedia.org/wiki/Baz_(qux)).",
			),
		).toEqual([
			"https://en.wikipedia.org/wiki/Foo_(bar)",
			"https://en.wikipedia.org/wiki/Baz_(qux)",
		]);
	});

	it("keeps non-ASCII letters of the URL", () => {
		expect(urls("https://ja.wikipedia.org/wiki/日本 について")).toEqual([
			"https://ja.wikipedia.org/wiki/日本",
		]);
	});

	it("removes repeated URLs and takes at most maxUrls", () => {
		expect(
			urls(
				"https://a.example/ https://b.example/ https://a.example/ https://c.example/ https://d.example/",
				3,
			),
		).toEqual([
			"https://a.example/",
			"https://b.example/",
			"https://c.example/",
		]);
		expect(urls("https://a.example/ https://a.example/", 1)).toEqual([
			"https://a.example/",
		]);
	});

	it("reads the text parts in order, each on its own", () => {
		expect(
			prefetchUrlsOf(
				["https://a.example/ ```", "https://b.example/", "https://a.example/"],
				10,
			),
		).toEqual(["https://a.example/", "https://b.example/"]);
		expect(
			prefetchUrlsOf(["https://a.example/", "https://b.example/"], 1),
		).toEqual(["https://a.example/"]);
		expect(prefetchUrlsOf([], 3)).toEqual([]);
		expect(prefetchUrlsOf(["no links here"], 3)).toEqual([]);
	});
});
