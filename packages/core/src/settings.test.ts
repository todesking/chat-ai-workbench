import { describe, expect, it } from "vitest";
import { GenerationSettingsSchema, PresetSettingsSchema } from "./settings.ts";

describe("GenerationSettingsSchema", () => {
	it("accepts a full settings object", () => {
		const settings = {
			provider: "anthropic",
			model: "claude-x",
			presetId: "0190a5c4-0000-7000-8000-000000000000",
			system: "Be concise.",
			params: {
				temperature: 0.7,
				topP: 0.9,
				topK: 40,
				maxOutputTokens: 1024,
				stopSequences: ["\n\n"],
				seed: 1,
				presencePenalty: 0,
				frequencyPenalty: 0,
			},
			providerOptions: { anthropic: { thinking: { type: "enabled" } } },
			extraBody: { metadata: { user_id: "x" }, list: [1, null, "a"] },
		};
		expect(GenerationSettingsSchema.parse(settings)).toEqual(settings);
	});

	it("requires provider and model", () => {
		expect(GenerationSettingsSchema.safeParse({ model: "m" }).success).toBe(
			false,
		);
		expect(GenerationSettingsSchema.safeParse({ provider: "p" }).success).toBe(
			false,
		);
	});

	it("rejects unknown keys and non-JSON values", () => {
		expect(
			GenerationSettingsSchema.safeParse({ provider: "p", model: "m", x: 1 })
				.success,
		).toBe(false);
		expect(
			GenerationSettingsSchema.safeParse({
				provider: "p",
				model: "m",
				extraBody: { f: () => 1 },
			}).success,
		).toBe(false);
		expect(
			GenerationSettingsSchema.safeParse({
				provider: "p",
				model: "m",
				params: { topK: 1.5 },
			}).success,
		).toBe(false);
	});
});

describe("PresetSettingsSchema", () => {
	it("does not allow presetId", () => {
		expect(
			PresetSettingsSchema.safeParse({ provider: "p", model: "m" }).success,
		).toBe(true);
		expect(
			PresetSettingsSchema.safeParse({
				provider: "p",
				model: "m",
				presetId: "x",
			}).success,
		).toBe(false);
	});
});
