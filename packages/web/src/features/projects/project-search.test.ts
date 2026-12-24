import { describe, expect, it } from "vitest";
import { validateProjectSearch } from "./project-search.ts";

describe("validateProjectSearch", () => {
	it("keeps only the documents tab", () => {
		expect(validateProjectSearch({ tab: "documents", x: 1 })).toEqual({
			tab: "documents",
		});
		expect(validateProjectSearch({ tab: "chats" })).toEqual({});
		expect(validateProjectSearch({})).toEqual({});
	});
});
