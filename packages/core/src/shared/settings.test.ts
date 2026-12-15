import { describe, expect, it } from "vitest";
import type { Preset } from "../config/schema.ts";
import type { JsonValue } from "./json-value.ts";
import { applyMergePatch } from "./merge-patch.ts";
import {
	applySettingsChanges,
	createPresetPatch,
	GenerationParamsSchema,
	type GenerationSettings,
	GenerationSettingsSchema,
	getPresetStatus,
	PresetSettingsSchema,
	presetToSettings,
	SettingsError,
} from "./settings.ts";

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
				reasoning: "low",
			},
			providerOptions: { anthropic: { thinking: { type: "enabled" } } },
			extraBody: { metadata: { user_id: "x" }, list: [1, null, "a"] },
			tools: { web_fetch: { maxChars: 1000 }, other: {} },
			maxSteps: 8,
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

describe("GenerationSettingsSchema tools and maxSteps", () => {
	const parse = (extra: Record<string, unknown>) =>
		GenerationSettingsSchema.safeParse({ provider: "p", model: "m", ...extra });

	it("accepts tool options keyed by tool name", () => {
		expect(parse({ tools: {} }).success).toBe(true);
		expect(parse({ tools: { web_fetch: { maxChars: 10 } } }).success).toBe(
			true,
		);
	});

	it.each([
		{ tools: { web_fetch: true } },
		{ tools: { web_fetch: null } },
		{ tools: { web_fetch: [1] } },
		{ tools: { "": {} } },
		{ tools: [] },
	])("rejects tools %j", (extra) => {
		expect(parse(extra).success).toBe(false);
	});

	it.each([1, 8, 100])("accepts maxSteps %j", (maxSteps) => {
		expect(parse({ maxSteps }).success).toBe(true);
	});

	it.each([0, -1, 1.5, "8", null])("rejects maxSteps %j", (maxSteps) => {
		expect(parse({ maxSteps }).success).toBe(false);
	});

	it("is part of the preset settings", () => {
		expect(
			PresetSettingsSchema.parse({
				provider: "p",
				model: "m",
				tools: { web_fetch: {} },
				maxSteps: 3,
			}),
		).toEqual({
			provider: "p",
			model: "m",
			tools: { web_fetch: {} },
			maxSteps: 3,
		});
	});
});

describe("GenerationParamsSchema reasoning", () => {
	it.each([
		"provider-default",
		"none",
		"minimal",
		"low",
		"medium",
		"high",
		"xhigh",
		"max",
	])("accepts %s", (reasoning) => {
		expect(GenerationParamsSchema.parse({ reasoning })).toEqual({ reasoning });
	});

	it.each(["maximum", "", "LOW", 1, null])("rejects %j", (reasoning) => {
		expect(GenerationParamsSchema.safeParse({ reasoning }).success).toBe(false);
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

const base: GenerationSettings = {
	provider: "anthropic",
	model: "claude-a",
	presetId: "preset-1",
	system: "Be concise.",
	params: { temperature: 0.5, topP: 0.9 },
};

describe("applySettingsChanges", () => {
	it("returns the base settings when there are no changes", () => {
		expect(applySettingsChanges(base, undefined)).toEqual(base);
		expect(applySettingsChanges(base, {})).toEqual(base);
	});

	it("applies a merge patch", () => {
		expect(
			applySettingsChanges(base, {
				model: "claude-b",
				system: null,
				params: { temperature: 1, topP: null, maxOutputTokens: 100 },
			}),
		).toEqual({
			provider: "anthropic",
			model: "claude-b",
			presetId: "preset-1",
			params: { temperature: 1, maxOutputTokens: 100 },
		});
		expect(base.model).toBe("claude-a");
	});

	it("adds and removes individual tools", () => {
		const withTools = applySettingsChanges(base, {
			tools: { web_fetch: { maxChars: 100 }, other: {} },
			maxSteps: 4,
		});
		expect(withTools.tools).toEqual({
			web_fetch: { maxChars: 100 },
			other: {},
		});
		expect(withTools.maxSteps).toBe(4);

		const removed = applySettingsChanges(withTools, {
			tools: { web_fetch: null },
		});
		expect(removed.tools).toEqual({ other: {} });
		expect(removed.maxSteps).toBe(4);

		const added = applySettingsChanges(removed, {
			tools: { web_fetch: { maxChars: 5 } },
		});
		expect(added.tools).toEqual({ other: {}, web_fetch: { maxChars: 5 } });

		const cleared = applySettingsChanges(added, {
			tools: null,
			maxSteps: null,
		});
		expect(cleared).toEqual(base);
	});

	it("fails with invalid_settings when the result violates the schema", () => {
		const cases: JsonValue[] = [
			{ model: null },
			{ params: { maxOutputTokens: -1 } },
			{ unknown: 1 },
			"not an object",
		];
		for (const changes of cases) {
			expect(() => applySettingsChanges(base, changes)).toThrow(
				expect.objectContaining({
					name: "SettingsError",
					code: "invalid_settings",
				}),
			);
		}
		try {
			applySettingsChanges(base, { params: { topK: 0.5 } });
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(SettingsError);
			expect(error).toMatchObject({
				code: "invalid_settings",
				issues: [{ path: ["params", "topK"] }],
			});
		}
	});
});

const preset: Preset = {
	id: "preset-2",
	name: "Fast",
	settings: {
		provider: "openai",
		model: "gpt-x",
		params: { temperature: 0.2 },
		providerOptions: { openai: { reasoningEffort: "low" } },
	},
};

describe("createPresetPatch", () => {
	it("turns the current settings into the preset with its presetId", () => {
		const patch = createPresetPatch(base, preset);
		expect(patch).toEqual({
			provider: "openai",
			model: "gpt-x",
			presetId: "preset-2",
			system: null,
			params: { temperature: 0.2, topP: null },
			providerOptions: { openai: { reasoningEffort: "low" } },
		});
		const applied = applySettingsChanges(base, patch);
		expect(applied).toEqual(presetToSettings(preset));
		expect(getPresetStatus(applied, [preset])).toEqual({
			kind: "unmodified",
			preset,
		});
	});

	it("writes every preset value even when unchanged", () => {
		const current = presetToSettings(preset);
		expect(createPresetPatch(current, preset)).toEqual({
			provider: "openai",
			model: "gpt-x",
			presetId: "preset-2",
			params: { temperature: 0.2 },
			providerOptions: { openai: { reasoningEffort: "low" } },
		});
	});

	it("can be applied on top of other settings as well", () => {
		const patch = createPresetPatch(base, preset);
		const other: GenerationSettings = {
			provider: "google",
			model: "gemini",
			extraBody: { a: 1 },
		};
		expect(applyMergePatch(other, patch)).toMatchObject(
			presetToSettings(preset),
		);
	});
});

describe("getPresetStatus", () => {
	const presets = [preset];

	it("reports settings without a preset", () => {
		const { presetId: _, ...settings } = base;
		expect(getPresetStatus(settings, presets)).toEqual({ kind: "none" });
	});

	it("reports a deleted preset", () => {
		expect(getPresetStatus(base, presets)).toEqual({
			kind: "deleted",
			presetId: "preset-1",
		});
	});

	it("reports unmodified settings regardless of key order", () => {
		const settings: GenerationSettings = {
			providerOptions: { openai: { reasoningEffort: "low" } },
			params: { temperature: 0.2 },
			model: "gpt-x",
			provider: "openai",
			presetId: "preset-2",
			system: undefined,
		};
		expect(getPresetStatus(settings, presets)).toEqual({
			kind: "unmodified",
			preset,
		});
	});

	it("reports modified settings", () => {
		const settings = applySettingsChanges(presetToSettings(preset), {
			params: { topP: 0.5 },
		});
		expect(getPresetStatus(settings, presets)).toEqual({
			kind: "modified",
			preset,
		});
		const withSystem = applySettingsChanges(presetToSettings(preset), {
			system: "x",
		});
		expect(getPresetStatus(withSystem, presets).kind).toBe("modified");
	});

	it("is not affected by later edits of the copied preset", () => {
		const settings = presetToSettings(preset);
		const edited: Preset = {
			...preset,
			settings: { ...preset.settings, model: "gpt-y" },
		};
		expect(settings.model).toBe("gpt-x");
		expect(getPresetStatus(settings, [edited]).kind).toBe("modified");
	});
});
