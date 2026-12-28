import { describe, expect, it } from "vitest";
import { base } from "./settings-form-test-utils.ts";
import { applyPatch } from "./settings-patch.ts";

describe("applyPatch", () => {
	it("applies pending changes and ignores invalid ones", () => {
		expect(applyPatch(base, { model: "other" }).model).toBe("other");
		expect(applyPatch(base, { model: null })).toBe(base);
	});
});
