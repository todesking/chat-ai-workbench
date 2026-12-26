import { describe, expect, it } from "vitest";
import { validateProjectSearch } from "./project-search.ts";

describe("validateProjectSearch", () => {
	it("keeps only the tabs other than Chats", () => {
		expect(validateProjectSearch({ tab: "documents", x: 1 })).toEqual({
			tab: "documents",
		});
		expect(validateProjectSearch({ tab: "system-prompt" })).toEqual({
			tab: "system-prompt",
		});
		expect(validateProjectSearch({ tab: "chats" })).toEqual({});
		expect(validateProjectSearch({})).toEqual({});
	});
});
