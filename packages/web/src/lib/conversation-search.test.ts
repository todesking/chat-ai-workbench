import { describe, expect, it } from "vitest";
import {
	validateConversationSearch,
	withAside,
	withoutFocus,
} from "./conversation-search.ts";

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

describe("withAside", () => {
	it("replaces or drops aside and keeps m", () => {
		expect(withAside({ m: "a", aside: "x" }, "y")).toEqual({
			m: "a",
			aside: "y",
		});
		expect(withAside({ m: "a", aside: "x" }, undefined)).toEqual({ m: "a" });
		expect(withAside({ other: 1 }, "y")).toEqual({ aside: "y" });
	});
});

describe("withoutFocus", () => {
	it("drops m and keeps aside", () => {
		expect(withoutFocus({ m: "a", aside: "x" })).toEqual({ aside: "x" });
		expect(withoutFocus({ m: "a" })).toEqual({});
	});
});
