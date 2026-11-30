import { describe, expect, it } from "vitest";
import { validateConversationSearch } from "./conversation-search.ts";

describe("validateConversationSearch", () => {
	it("keeps only a non-empty m", () => {
		expect(validateConversationSearch({ m: "x", other: 1 })).toEqual({
			m: "x",
		});
		expect(validateConversationSearch({ m: 12 })).toEqual({ m: "12" });
		expect(validateConversationSearch({ m: "" })).toEqual({});
		expect(validateConversationSearch({ m: { a: 1 } })).toEqual({});
		expect(validateConversationSearch({})).toEqual({});
	});

	it("keeps only a non-empty aside", () => {
		expect(validateConversationSearch({ aside: "x", other: 1 })).toEqual({
			aside: "x",
		});
		expect(validateConversationSearch({ aside: 12 })).toEqual({
			aside: "12",
		});
		expect(validateConversationSearch({ aside: "" })).toEqual({});
		expect(validateConversationSearch({ aside: ["x"] })).toEqual({});
		expect(validateConversationSearch({ aside: null })).toEqual({});
	});

	it("keeps m and aside together", () => {
		expect(validateConversationSearch({ m: "a", aside: "b" })).toEqual({
			m: "a",
			aside: "b",
		});
		expect(validateConversationSearch({ m: "", aside: "b" })).toEqual({
			aside: "b",
		});
	});
});
