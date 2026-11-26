import { describe, expect, it } from "vitest";
import { extractArticle } from "./article.ts";
import { decodeBody, parseContentType } from "./extract.ts";
import { articleHtml, JAPANESE, legacyArticleBytes } from "./fixtures.ts";

describe("parseContentType", () => {
	it("parses the media type and charset", () => {
		expect(parseContentType(null)).toBeUndefined();
		expect(parseContentType("")).toBeUndefined();
		expect(parseContentType("Text/HTML")).toEqual({ mediaType: "text/html" });
		expect(parseContentType('text/html; foo=bar; Charset="Shift_JIS"')).toEqual(
			{ mediaType: "text/html", charset: "Shift_JIS" },
		);
	});
});

describe("decodeBody", () => {
	for (const encoding of ["shift_jis", "euc-jp"] as const) {
		it(`decodes ${encoding} HTML with the charset in the header`, () => {
			const bytes = legacyArticleBytes(encoding, "");
			const text = decodeBody(bytes, {
				mediaType: "text/html",
				charset: encoding,
			});
			expect(text).toContain(`<h1>${JAPANESE.title}</h1>`);
			expect(text).toContain(JAPANESE.sentence);
		});

		it(`decodes ${encoding} HTML with only <meta charset>`, () => {
			const bytes = legacyArticleBytes(
				encoding,
				`<meta charset="${encoding}">`,
			);
			const text = decodeBody(bytes, { mediaType: "text/html" });
			expect(text).toContain(`<h1>${JAPANESE.title}</h1>`);
		});

		it(`decodes ${encoding} HTML with only http-equiv`, () => {
			const bytes = legacyArticleBytes(
				encoding,
				`<meta http-equiv="Content-Type" content="text/html; charset=${encoding}">`,
			);
			const text = decodeBody(bytes, { mediaType: "text/html" });
			expect(text).toContain(`<h1>${JAPANESE.title}</h1>`);
		});

		it(`decodes ${encoding} plain text with the charset in the header`, () => {
			const text = decodeBody(JAPANESE[encoding].sentence, {
				mediaType: "text/plain",
				charset: encoding,
			});
			expect(text).toBe(JAPANESE.sentence);
		});
	}

	it("prefers the header charset over the meta declaration", () => {
		const bytes = legacyArticleBytes("euc-jp", '<meta charset="shift_jis">');
		const text = decodeBody(bytes, {
			mediaType: "text/html",
			charset: "EUC-JP",
		});
		expect(text).toContain(JAPANESE.title);
	});

	it("defaults to UTF-8 and ignores unknown charsets", () => {
		const bytes = new TextEncoder().encode("<p>日本語</p>");
		expect(decodeBody(bytes, { mediaType: "text/html" })).toBe("<p>日本語</p>");
		expect(
			decodeBody(bytes, { mediaType: "text/plain", charset: "x-bogus" }),
		).toBe("<p>日本語</p>");
	});
});

describe("extractArticle", () => {
	it("extracts the article as Markdown with absolute links", () => {
		const article = extractArticle(
			articleHtml(),
			"https://example.com/posts/2026/article.html",
		);
		expect(article).toMatchObject({
			title: "Example Article",
			byline: "By Jane Writer",
			siteName: "Example Site",
			publishedTime: "2026-01-01T00:00:00Z",
		});
		const markdown = article?.markdown ?? "";
		expect(markdown).toContain(
			"This paragraph is part of the main article body.",
		);
		expect(markdown).toContain(
			"[the related page](https://example.com/posts/related/page.html)",
		);
		expect(markdown).toMatch(/\| Name \| Value \|/);
		expect(markdown).not.toContain("Copyright footer text");
		expect(markdown).not.toContain("Contact");
	});

	it("returns undefined when there is no article", () => {
		expect(
			extractArticle("<html><body></body></html>", "https://example.com/"),
		).toBeUndefined();
	});
});
