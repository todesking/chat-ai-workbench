import { describe, expect, it } from "vitest";
import type { TokenEstimate } from "../../api/types.ts";
import { cacheMark, formatTokenEstimate, sumTokens } from "./token-estimate.ts";

const t = (tokens: number, cachedTokens = 0): TokenEstimate => ({
	tokens,
	cachedTokens,
});

describe("sumTokens", () => {
	it("adds the counted estimates, skipping those not counted", () => {
		expect(sumTokens([t(3, 1), null, t(4, 2), undefined])).toEqual(t(7, 3));
	});

	it("is null when nothing is counted", () => {
		expect(sumTokens([])).toBeNull();
		expect(sumTokens([null, undefined])).toBeNull();
	});

	it("counts estimates of 0 tokens", () => {
		expect(sumTokens([t(0)])).toEqual(t(0));
	});
});

describe("cacheMark", () => {
	it("marks an element read from the cache whole", () => {
		expect(cacheMark(t(5, 5))).toEqual({ kind: "all" });
	});

	it("gives the cached tokens of an element read from the cache in part", () => {
		expect(cacheMark(t(5, 2))).toEqual({ kind: "some", cachedTokens: 2 });
	});

	it("marks nothing without cached tokens", () => {
		expect(cacheMark(t(5))).toBeNull();
		expect(cacheMark(t(0))).toBeNull();
	});
});

describe("formatTokenEstimate", () => {
	it("names the count with its cache mark", () => {
		expect(formatTokenEstimate(t(1))).toBe("1 token");
		expect(formatTokenEstimate(t(1234))).toBe("1,234 tokens");
		expect(formatTokenEstimate(t(12, 12))).toBe("12 tokens · cached");
		expect(formatTokenEstimate(t(1234, 200))).toBe("1,234 tokens · 200 cached");
	});
});
