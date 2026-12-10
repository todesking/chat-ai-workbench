import { describe, expect, it } from "vitest";
import { highlightSegments, splitSearchQuery } from "./search.ts";

describe("splitSearchQuery", () => {
	it("splits at spaces, tabs, newlines and ideographic spaces", () => {
		expect(splitSearchQuery(" foo\tbar\nbaz　型  設定 ")).toEqual([
			"foo",
			"bar",
			"baz",
			"型",
			"設定",
		]);
	});

	it("keeps a quoted phrase as one term", () => {
		expect(splitSearchQuery('a "foo bar　baz" b')).toEqual([
			"a",
			"foo bar　baz",
			"b",
		]);
	});

	it("starts a phrase at a quote inside a word", () => {
		expect(splitSearchQuery('foo"bar baz"qux')).toEqual([
			"foo",
			"bar baz",
			"qux",
		]);
	});

	it("runs an unclosed quote to the end of the line", () => {
		expect(splitSearchQuery('a "foo bar')).toEqual(["a", "foo bar"]);
		expect(splitSearchQuery('a "foo bar\nbaz')).toEqual([
			"a",
			"foo bar",
			"baz",
		]);
	});

	it("drops empty terms", () => {
		expect(splitSearchQuery('"" " " foo')).toEqual(["foo"]);
		expect(splitSearchQuery(" 　 ")).toEqual([]);
	});
});

const marked = (segments: { text: string; match: boolean }[]) =>
	segments.map((s) => (s.match ? `[${s.text}]` : s.text)).join("");

describe("highlightSegments", () => {
	it("splits the text at the occurrences, ignoring case", () => {
		expect(highlightSegments("Hello hello HELLO", ["hello"])).toEqual([
			{ text: "Hello", match: true },
			{ text: " ", match: false },
			{ text: "hello", match: true },
			{ text: " ", match: false },
			{ text: "HELLO", match: true },
		]);
	});

	it("marks the occurrences of every term", () => {
		expect(marked(highlightSegments("型と設定の話", ["設定", "型"]))).toBe(
			"[型]と[設定]の話",
		);
	});

	it("merges overlapping and adjacent occurrences", () => {
		expect(marked(highlightSegments("xabcdx", ["abc", "bcd"]))).toBe(
			"x[abcd]x",
		);
		expect(marked(highlightSegments("aaaa", ["aa"]))).toBe("[aaaa]");
		expect(marked(highlightSegments("foobar", ["foo", "bar"]))).toBe(
			"[foobar]",
		);
	});

	it("treats regular expression characters in terms literally", () => {
		expect(
			marked(
				highlightSegments("a.b a+b (x) [y] a\\b $1", [
					"a+b",
					"(x)",
					"[y]",
					"a\\b",
					"$1",
				]),
			),
		).toBe("a.b [a+b] [(x)] [[y]] [a\\b] [$1]");
		expect(marked(highlightSegments("axb a.b", ["a.b"]))).toBe("axb [a.b]");
	});

	it("leaves the text whole without maxLength", () => {
		const text = `${"x".repeat(300)} foo\nbar`;
		expect(marked(highlightSegments(text, ["foo"]))).toBe(
			`${"x".repeat(300)} [foo]\nbar`,
		);
	});

	it("returns the text unmarked when no term occurs", () => {
		expect(highlightSegments("nothing", ["foo"])).toEqual([
			{ text: "nothing", match: false },
		]);
	});

	describe("with maxLength", () => {
		it("cuts around the first occurrence and adds ellipses", () => {
			const text = `${"a".repeat(100)}foo${"b".repeat(300)}`;
			const result = marked(
				highlightSegments(text, ["foo"], { maxLength: 200, context: 40 }),
			);
			expect(result).toBe(`…${"a".repeat(40)}[foo]${"b".repeat(157)}…`);
		});

		it("does not cut the start when the occurrence is near it", () => {
			const text = `ab foo ${"c".repeat(300)}`;
			const result = highlightSegments(text, ["foo"], { maxLength: 20 });
			expect(marked(result)).toBe(`ab [foo] ${"c".repeat(13)}…`);
		});

		it("keeps the full length when the occurrence is near the end", () => {
			const text = `${"a".repeat(300)}foo`;
			const result = highlightSegments(text, ["foo"], { maxLength: 20 });
			expect(marked(result)).toBe(`…${"a".repeat(17)}[foo]`);
		});

		it("leaves a short text uncut", () => {
			expect(
				marked(highlightSegments("short foo", ["foo"], { maxLength: 200 })),
			).toBe("short [foo]");
		});

		it("folds newlines into single spaces", () => {
			expect(
				marked(
					highlightSegments("first\n\n  foo\r\nlast", ["foo"], {
						maxLength: 200,
					}),
				),
			).toBe("first [foo] last");
		});

		it("cuts an occurrence crossing the end", () => {
			const text = `${"a".repeat(10)}foobar${"b".repeat(10)}`;
			const result = highlightSegments(text, ["bar", "a".repeat(5)], {
				maxLength: 14,
				context: 0,
			});
			expect(marked(result)).toBe("[aaaaaaaaaa]foo[b]…");
		});

		it("does not split a surrogate pair", () => {
			const text = `${"😀".repeat(10)}foo${"😀".repeat(10)}`;
			const result = highlightSegments(text, ["foo"], {
				maxLength: 10,
				context: 3,
			});
			expect(marked(result)).toBe("…😀😀[foo]😀😀…");
		});
	});
});
