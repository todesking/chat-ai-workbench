import { REASONING_LEVELS } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { formFromSettings } from "./settings-form.ts";
import { paramState, reasoningChoices } from "./settings-form-view.ts";

describe("paramState", () => {
	const form = formFromSettings({
		provider: "p",
		model: "m",
		params: { topK: 5, stopSequences: [], reasoning: "low" },
	});

	it("shows every parameter when the provider does not tell what it takes", () => {
		expect(paramState(form, "temperature", undefined)).toBe("sent");
		expect(paramState(form, "stopSequences", undefined)).toBe("sent");
	});

	it("shows parameters that are not sent only while they are set", () => {
		const supported = ["reasoning", "seed"] as const;
		expect(paramState(form, "reasoning", supported)).toBe("sent");
		expect(paramState(form, "seed", supported)).toBe("sent");
		expect(paramState(form, "temperature", supported)).toBe("hidden");
		expect(paramState(form, "topK", supported)).toBe("unsent");
		expect(paramState(form, "stopSequences", supported)).toBe("unsent");
		expect(paramState(form, "reasoning", [])).toBe("unsent");
		expect(
			paramState({ ...form, stopSequences: " " }, "stopSequences", supported),
		).toBe("hidden");
	});
});

describe("reasoningChoices", () => {
	const values = (...args: Parameters<typeof reasoningChoices>) =>
		reasoningChoices(...args).options.map(({ value }) => value);

	it("offers every level when the model does not tell", () => {
		expect(values("max", undefined)).toEqual(REASONING_LEVELS);
		expect(reasoningChoices("max", undefined).unlisted).toBe(false);
	});

	it("offers the model's levels and the provider's default", () => {
		const levels = ["none", "low", "high"] as const;
		expect(values("", levels)).toEqual([
			"provider-default",
			"none",
			"low",
			"high",
		]);
		for (const current of ["", "provider-default", "low"] as const) {
			expect(reasoningChoices(current, levels).unlisted).toBe(false);
		}
	});

	it("keeps a current level the model does not list", () => {
		expect(values("medium", ["low", "high"])).toEqual([
			"provider-default",
			"low",
			"medium",
			"high",
		]);
		expect(reasoningChoices("medium", ["low", "high"]).unlisted).toBe(true);
	});
});
