import { describe, expect, it } from "vitest";
import { fieldOf, toolOptionErrors } from "./settings-fields.ts";

describe("tool option fields", () => {
	it("binds a settings path below a tool's option to the option", () => {
		expect(fieldOf(["tools", "web_fetch"])).toBe("tools.web_fetch");
		expect(fieldOf(["tools", "web_fetch", "maxChars"])).toBe(
			"tools.web_fetch.maxChars",
		);
		expect(fieldOf(["tools", "web_fetch", "list", 0])).toBe(
			"tools.web_fetch.list",
		);
	});

	it("gathers the errors of one tool's options", () => {
		expect(
			toolOptionErrors(
				{
					"tools.a": "whole",
					"tools.a.x": "bad x",
					"tools.ab.y": "other tool",
					maxSteps: "steps",
				},
				"a",
			),
		).toEqual({ options: "whole", fields: { x: "bad x" } });
		expect(toolOptionErrors({}, "a")).toEqual({ fields: {} });
	});
});
