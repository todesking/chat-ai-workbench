import { describe, expect, it } from "vitest";
import { type SourcePoint, sourceQuote, sourceRange } from "./source-range.ts";

const text = (
	start: number,
	end: number,
	offset: number,
	length = end - start,
): SourcePoint => ({ kind: "text", start, end, length, offset });

describe("sourceRange", () => {
	it("maps offsets inside text nodes", () => {
		expect(sourceRange(text(10, 20, 3), text(30, 40, 5))).toEqual({
			start: 13,
			end: 35,
		});
	});

	it("takes nodes whose rendered length differs from the source whole", () => {
		// `a \* b` renders as `a * b`.
		const escaped = (offset: number) => text(0, 6, offset, 5);
		expect(sourceRange(escaped(2), escaped(3))).toEqual({ start: 0, end: 6 });
		// The edges of such a node still map exactly.
		expect(sourceRange(escaped(0), escaped(5))).toEqual({ start: 0, end: 6 });
	});

	it("includes atomic elements whole", () => {
		const math: SourcePoint = { kind: "atomic", start: 5, end: 12 };
		expect(sourceRange(math, text(20, 30, 2))).toEqual({ start: 5, end: 22 });
		expect(sourceRange(text(0, 5, 1), math)).toEqual({ start: 1, end: 12 });
	});

	it("takes part of the code within one code block", () => {
		const code = (offset: number): SourcePoint => ({
			kind: "code",
			start: 10,
			end: 40,
			bodyStart: 16,
			offset,
		});
		expect(sourceRange(code(2), code(7))).toEqual({ start: 18, end: 23 });
		// Reaching out of the block takes it with its fences.
		expect(sourceRange(text(0, 8, 4), code(7))).toEqual({ start: 4, end: 40 });
		expect(sourceRange(code(2), text(42, 50, 3))).toEqual({
			start: 10,
			end: 45,
		});
		const other: SourcePoint = {
			kind: "code",
			start: 50,
			end: 70,
			bodyStart: 55,
			offset: 1,
		};
		expect(sourceRange(code(2), other)).toEqual({ start: 10, end: 70 });
	});
});

describe("sourceQuote", () => {
	it("slices the source and trims it", () => {
		const source = "one\n\n two three \n\nfour";
		expect(sourceQuote(source, text(5, 16, 0), text(5, 16, 11))).toBe(
			"two three",
		);
	});

	it("is empty for empty or reversed ranges", () => {
		expect(sourceQuote("a  b", text(0, 4, 1), text(0, 4, 3))).toBe("");
		expect(sourceQuote("abcd", text(0, 4, 3), text(0, 4, 1))).toBe("");
	});
});
