import { describe, expect, it } from "vitest";
import { hasSearchTerms } from "./search-terms.ts";

describe("hasSearchTerms", () => {
	it("is false for missing and blank queries", () => {
		expect(hasSearchTerms(undefined)).toBe(false);
		expect(hasSearchTerms("")).toBe(false);
		expect(hasSearchTerms(" 　\t")).toBe(false);
		expect(hasSearchTerms('""')).toBe(false);
		expect(hasSearchTerms("word")).toBe(true);
		expect(hasSearchTerms(' "a phrase" ')).toBe(true);
	});
});
