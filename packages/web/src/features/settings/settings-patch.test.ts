import { describe, expect, it } from "vitest";
import { base } from "./settings-form-test-utils.ts";
import { applicablePatch, applyPatch } from "./settings-patch.ts";

describe("applyPatch", () => {
	it("applies pending changes and ignores invalid ones", () => {
		expect(applyPatch(base, { model: "other" }).model).toBe("other");
		expect(applyPatch(base, { model: null })).toBe(base);
	});
});

describe("applicablePatch", () => {
	it("gives the changes unless they are ignored", () => {
		expect(applicablePatch(base, { model: "other" })).toEqual({
			model: "other",
		});
		expect(applicablePatch(base, {})).toEqual({});
		expect(applicablePatch(base, { model: null })).toEqual({});
		expect(applicablePatch(base, { model: "other", unknown: 1 })).toEqual({});
	});

	it("gives the changes while the base is not known", () => {
		expect(applicablePatch(undefined, { model: null })).toEqual({
			model: null,
		});
	});
});
