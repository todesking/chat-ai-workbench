import { describe, expect, it } from "vitest";
import { providerOptionsView } from "./provider-options.ts";
import { formFromSettings } from "./settings-form.ts";
import { base } from "./settings-form-test-utils.ts";

describe("formFromSettings", () => {
	it("shows unset values as empty text", () => {
		const form = formFromSettings({ provider: "p", model: "m" });
		expect(form.system).toBe("");
		expect(form.params.temperature).toBe("");
		expect(form.stopSequences).toBe("");
		expect(form.reasoning).toBe("");
		expect(providerOptionsView(form.providerOptions, undefined).json).toBe("");
		expect(form.extraBody).toBe("");
	});

	it("shows set values", () => {
		const form = formFromSettings(base);
		expect(form.params.temperature).toBe("0.7");
		expect(form.stopSequences).toBe('["END"]');
		expect(JSON.parse(form.extraBody)).toEqual({ foo: { bar: 1 } });
	});
});
