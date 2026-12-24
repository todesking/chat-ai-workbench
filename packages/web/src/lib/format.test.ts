import { describe, expect, it } from "vitest";
import { countLabel, prettyJson } from "./format.ts";

describe("prettyJson", () => {
	it("indents values and JSON text and keeps other text", () => {
		expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
		expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
		expect(prettyJson("not json")).toBe("not json");
	});
});

describe("countLabel", () => {
	it("uses the plural except for one", () => {
		expect(countLabel(1, "aside")).toBe("1 aside");
		expect(countLabel(2, "aside")).toBe("2 asides");
		expect(countLabel(0, "question")).toBe("0 questions");
	});
});
