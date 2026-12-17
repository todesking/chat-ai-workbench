import { describe, expect, it } from "vitest";
import { countCodePoints, splitText, textRange } from "./text-range.ts";

describe("textRange", () => {
	it("returns the rest when it fits", () => {
		expect(textRange("abcdef", 2, 4)).toEqual({
			text: "cdef",
			nextOffset: null,
		});
	});

	it("cuts after the last line break in the second half", () => {
		expect(textRange("ab\ncd\nefgh", 0, 8)).toEqual({
			text: "ab\ncd\n",
			nextOffset: 6,
		});
	});

	it("cuts at the limit when the only line break is in the first half", () => {
		expect(textRange("a\nbcdefghij", 0, 6)).toEqual({
			text: "a\nbcde",
			nextOffset: 6,
		});
	});

	it("counts code points", () => {
		expect(textRange("😀😀😀😀", 1, 2)).toEqual({
			text: "😀😀",
			nextOffset: 3,
		});
	});

	it("is empty from the end of the text on", () => {
		expect(textRange("abc", 3, 2)).toEqual({ text: "", nextOffset: null });
		expect(textRange("abc", 5, 2)).toEqual({ text: "", nextOffset: null });
	});
});

describe("splitText", () => {
	it("has no pieces for an empty text", () => {
		expect(splitText("", 10)).toEqual([]);
	});

	it("cuts after line breaks in the second half of each piece", () => {
		expect(splitText("abc\nde\nfghij\nk", 8)).toEqual([
			{ offset: 0, text: "abc\nde\n" },
			{ offset: 7, text: "fghij\nk" },
		]);
	});

	it("cuts at the limit when a line break is only in the first half", () => {
		expect(splitText("a\nbcdefghijklm", 6)).toEqual([
			{ offset: 0, text: "a\nbcde" },
			{ offset: 6, text: "fghijk" },
			{ offset: 12, text: "lm" },
		]);
	});

	it("gives the pieces of successive textRange calls", () => {
		const lines = Array.from(
			{ length: 200 },
			(_, i) => `${"😀x".repeat(i % 7)}${"y".repeat((i * 13) % 31)}`,
		);
		const text = lines.join("\n");
		for (const maxChars of [5, 16, 50, 101]) {
			const expected = [];
			let offset: number | null = 0;
			while (offset !== null) {
				const range = textRange(text, offset, maxChars);
				expected.push({ offset, text: range.text });
				offset = range.nextOffset;
			}
			expect(splitText(text, maxChars)).toEqual(expected);
		}
		expect(
			splitText(text, 50)
				.map((piece) => piece.text)
				.join(""),
		).toBe(text);
	});
});

describe("countCodePoints", () => {
	it("counts surrogate pairs once", () => {
		expect(countCodePoints("a😀b")).toBe(3);
	});
});
