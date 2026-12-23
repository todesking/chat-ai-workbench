import { describe, expect, it } from "vitest";
import { escapeInline, escapeLine } from "./markdown.ts";

describe("escapeInline", () => {
	it("escapes what Markdown would read as markup", () => {
		expect(escapeInline("*a* **b** __init__ ~c~ 5~10")).toBe(
			"\\*a\\* \\*\\*b\\*\\* \\_\\_init__ \\~c\\~ 5\\~10",
		);
		expect(escapeInline("`code` $$x$$ [a](b) ![c](d)")).toBe(
			"\\`code\\` \\$$x\\$$ [a\\](b) ![c\\](d)",
		);
		expect(escapeInline("\\*a \\[x\\] end\\")).toBe(
			"\\\\\\*a \\\\[x\\\\] end\\\\",
		);
	});

	it("leaves alone what marks nothing", () => {
		for (const text of [
			"Fares [2026] (part 1) #3 - a > b | c",
			"snake_case_name and a__b, 2 * 3 ~ 6, $5 and $10",
			"C:\\dir 1. first",
			"<strong>Bold</strong><br>A &amp; B <div>",
		]) {
			expect(escapeInline(text)).toBe(text);
		}
	});

	it("keeps the address of URLs", () => {
		for (const text of [
			"see https://example.com/a_b/Foo_(bar), and www.example.com/a_b.",
			"https://example.com/?q=[1]&b=2",
		]) {
			expect(escapeInline(text)).toBe(text);
		}
		expect(escapeInline("*(https://example.com/*/_x_).* www.a.com/_x")).toBe(
			"\\*(<https://example.com/*/_x>\\_).\\* www\\.a.com/\\_x",
		);
		expect(escapeInline("https://example.com/*/Foo_(bar)")).toBe(
			"<https://example.com/*/Foo_(bar)>",
		);
	});
});

describe("escapeLine", () => {
	it("escapes what starts a block", () => {
		for (const [text, escaped] of [
			["# a", "\\# a"],
			["> a", "\\> a"],
			["- a", "\\- a"],
			["+ a", "\\+ a"],
			["* a", "\\* a"],
			["1. a", "1\\. a"],
			["1) a", "1\\) a"],
			["---", "\\---"],
			["===", "\\==="],
			["|---|", "\\|---|"],
			["<table> a", "\\<table> a"],
			["<!-- a", "\\<!-- a"],
			["[^1]: a", "\\[^1]: a"],
			["~~~ a", "\\~\\~\\~ a"],
		] as const) {
			expect(escapeLine(text)).toBe(escaped);
		}
	});

	it("leaves other lines alone", () => {
		for (const text of [
			"#tag",
			"-5 degrees",
			"2026. A year",
			"1.5 hours",
			"<strong>a</strong>",
			"<br>a",
			"[1]: a",
		]) {
			expect(escapeLine(text)).toBe(text);
		}
	});
});
