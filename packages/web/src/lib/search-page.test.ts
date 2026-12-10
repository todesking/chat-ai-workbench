import { describe, expect, it } from "vitest";
import {
	hasSearchTerms,
	searchHitLink,
	searchTitleLink,
	validateSearchPageSearch,
} from "./search-page.ts";

describe("validateSearchPageSearch", () => {
	it("keeps a non-empty q as typed", () => {
		expect(validateSearchPageSearch({ q: "two words", other: 1 })).toEqual({
			q: "two words",
		});
		expect(validateSearchPageSearch({ q: "  " })).toEqual({ q: "  " });
		expect(validateSearchPageSearch({ q: '"a phrase"' })).toEqual({
			q: '"a phrase"',
		});
	});

	it("turns values the router parsed as JSON back into text", () => {
		expect(validateSearchPageSearch({ q: 42 })).toEqual({ q: "42" });
		expect(validateSearchPageSearch({ q: false })).toEqual({ q: "false" });
	});

	it("drops an empty or non-text q", () => {
		expect(validateSearchPageSearch({ q: "" })).toEqual({});
		expect(validateSearchPageSearch({ q: null })).toEqual({});
		expect(validateSearchPageSearch({ q: ["a"] })).toEqual({});
		expect(validateSearchPageSearch({ q: { a: 1 } })).toEqual({});
		expect(validateSearchPageSearch({ q: Number.NaN })).toEqual({});
		expect(validateSearchPageSearch({})).toEqual({});
	});
});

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

describe("searchTitleLink", () => {
	it("opens the conversation with the query", () => {
		expect(searchTitleLink("c1", "word")).toEqual({
			to: "/c/$conversationId",
			params: { conversationId: "c1" },
			search: { q: "word" },
		});
	});
});

describe("searchHitLink", () => {
	it("only scrolls to a hit on the displayed branch", () => {
		expect(
			searchHitLink(
				"c1",
				{ messageId: "m1", branch: "active", asideSource: null },
				"word",
			),
		).toEqual({
			to: "/c/$conversationId",
			params: { conversationId: "c1" },
			search: { hit: "m1", q: "word" },
		});
	});

	it("focuses another branch at the hit", () => {
		expect(
			searchHitLink(
				"c1",
				{ messageId: "m2", branch: "other", asideSource: null },
				"word",
			).search,
		).toEqual({ m: "m2", hit: "m2", q: "word" });
	});

	it("opens the aside at the hit", () => {
		expect(
			searchHitLink(
				"c1",
				{
					messageId: "m3",
					branch: "aside",
					asideSource: { id: "a1", onActiveBranch: true },
				},
				"word",
			).search,
		).toEqual({ aside: "m3", hit: "m3", q: "word" });
	});

	it("also focuses the aside's source when it is on another branch", () => {
		expect(
			searchHitLink(
				"c1",
				{
					messageId: "m3",
					branch: "aside",
					asideSource: { id: "a1", onActiveBranch: false },
				},
				"word",
			).search,
		).toEqual({ m: "a1", aside: "m3", hit: "m3", q: "word" });
	});
});
