import { describe, expect, it } from "vitest";
import { escapeInline, escapeLine } from "./markdown.ts";

describe("escapeInline", () => {
	it("escapes what Markdown would read as markup", () => {
		expect(escapeInline("*a* **b** __init__ ~c~ 5~10")).toBe(
			"\\*a\\* \\*\\*b\\*\\* \\_\\_init__ \\~c\\~ 5\\~10",
		);
		expect(escapeInline("a * ** b _* c")).toBe("a * ** b \\_\\* c");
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
			'Vec<T>, <a title="*x*"> and </b>, a < b, x <y, z> <3',
			"<!-- *a* --> <?php $$a ?> <!DOCTYPE html> <![CDATA[ *b* ]]>",
			"<https://example.com/_a_>",
		]) {
			expect(escapeInline(text)).toBe(text);
		}
	});

	it("escapes HTML that would go on in the lines below", () => {
		for (const [text, escaped] of [
			[
				"php - What is the difference between <?php and <?=",
				"php - What is the difference between \\<?php and \\<?=",
			],
			["html - What does <!-- mean?", "html - What does \\<!-- mean?"],
			["The <!DOCTYPE html declaration", "The \\<!DOCTYPE html declaration"],
			["<b>a</b> <![CDATA[ x", "<b>a</b> \\<![CDATA[ x"],
			['Use <a href="*x> or', 'Use \\<a href="\\*x> or'],
			["Close <div class=", "Close \\<div class="],
			["Close <img src=x", "Close \\<img src=x"],
			["Close </div", "Close \\</div"],
			["https://example.com/<?php", "<https://example.com/>\\<?php"],
		] as const) {
			expect(escapeInline(text)).toBe(escaped);
		}
	});

	it("escapes markup in a tag that Markdown does not take for one", () => {
		expect(escapeInline("<a href=x/_y_>")).toBe("<a href=x/\\_y_>");
		expect(escapeInline("<a href=/_y_>")).toBe("<a href=/_y_>");
	});

	it("keeps the brackets of what is not a URL", () => {
		for (const [text, escaped] of [
			["std::vector<std::string> v", "std::vector\\<std::string> v"],
			[
				"std::map<std::string, std::vector<int>>",
				"std::map<std::string, std::vector<int>>",
			],
			["Ann <me@example.com>", "Ann \\<me@example.com>"],
			["<https://example.com/a_b>", "<https://example.com/a_b>"],
		] as const) {
			expect(escapeInline(text)).toBe(escaped);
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
			["<!-- *a* --> b", "\\<!-- \\*a\\* --> b"],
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
