import { describe, expect, it } from "vitest";
import {
	validateConversationSearch,
	withAside,
	withoutFocus,
	withoutSearchHit,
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

	it("keeps only a non-empty hit", () => {
		expect(validateConversationSearch({ hit: "x" })).toEqual({ hit: "x" });
		expect(validateConversationSearch({ hit: 12 })).toEqual({ hit: "12" });
		expect(validateConversationSearch({ hit: "" })).toEqual({});
		expect(validateConversationSearch({ hit: { a: 1 } })).toEqual({});
	});

	it("keeps a non-empty q as text", () => {
		expect(validateConversationSearch({ q: "two words" })).toEqual({
			q: "two words",
		});
		expect(validateConversationSearch({ q: " " })).toEqual({ q: " " });
		expect(validateConversationSearch({ q: 12 })).toEqual({ q: "12" });
		expect(validateConversationSearch({ q: true })).toEqual({ q: "true" });
		expect(validateConversationSearch({ q: "" })).toEqual({});
		expect(validateConversationSearch({ q: ["x"] })).toEqual({});
		expect(validateConversationSearch({ q: null })).toEqual({});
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

	it("keeps hit and q", () => {
		expect(withAside({ m: "a", hit: "h", q: "word" }, "y")).toEqual({
			m: "a",
			aside: "y",
			hit: "h",
			q: "word",
		});
		expect(withAside({ aside: "x", hit: "h", q: "word" }, undefined)).toEqual({
			hit: "h",
			q: "word",
		});
	});
});

describe("withoutFocus", () => {
	it("drops m and keeps aside", () => {
		expect(withoutFocus({ m: "a", aside: "x" })).toEqual({ aside: "x" });
		expect(withoutFocus({ m: "a" })).toEqual({});
	});

	it("keeps hit and q", () => {
		expect(
			withoutFocus({ m: "a", aside: "x", hit: "h", q: "word", other: 1 }),
		).toEqual({ aside: "x", hit: "h", q: "word" });
	});
});

describe("withoutSearchHit", () => {
	it("drops hit and q and keeps m and aside", () => {
		expect(
			withoutSearchHit({ m: "a", aside: "b", hit: "h", q: "word", other: 1 }),
		).toEqual({ m: "a", aside: "b" });
		expect(withoutSearchHit({ hit: "h", q: "word" })).toEqual({});
	});
});
