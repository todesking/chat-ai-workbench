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
});
