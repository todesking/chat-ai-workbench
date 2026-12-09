import type { GenerationSettings } from "@caw/core/settings";
import { describe, expect, it } from "vitest";
import { formatSettingsValue, settingsDiffRows } from "./settings-diff.ts";

const base: GenerationSettings = {
	provider: "openai",
	model: "gpt-5",
	presetId: "p1",
	system: "Be brief.",
	params: { temperature: 0.5 },
	tools: { web_fetch: {} },
};

describe("settingsDiffRows", () => {
	it("is empty when nothing differs", () => {
		expect(
			settingsDiffRows(base, structuredClone(base), { comparePresetId: true }),
		).toEqual([]);
	});

	it("treats members set to undefined as unset", () => {
		expect(
			settingsDiffRows(
				base,
				{ ...base, params: { temperature: 0.5, topP: undefined } },
				{ comparePresetId: true },
			),
		).toEqual([]);
	});

	it("tells added, removed and changed values apart", () => {
		expect(
			settingsDiffRows(
				base,
				{
					...base,
					model: "gpt-5-mini",
					params: { topP: 0.9 },
					maxSteps: 4,
				},
				{ comparePresetId: true },
			),
		).toEqual([
			{
				key: "model",
				base: "gpt-5",
				target: "gpt-5-mini",
				kind: "changed",
			},
			{
				key: "params.temperature",
				base: 0.5,
				target: undefined,
				kind: "removed",
			},
			{ key: "params.topP", base: undefined, target: 0.9, kind: "added" },
			{ key: "maxSteps", base: undefined, target: 4, kind: "added" },
		]);
	});

	it("orders the rows by section and the map keys alphabetically", () => {
		const rows = settingsDiffRows(
			{ provider: "a", model: "m" },
			{
				provider: "b",
				model: "n",
				presetId: "p",
				maxSteps: 2,
				tools: { web_fetch: {}, kagi_search: {} },
				extraBody: { z: 1, a: 2 },
				providerOptions: { openai: { x: 1 }, anthropic: { y: 2 } },
				params: { topP: 1, seed: 3, temperature: 0 },
			},
			{ comparePresetId: true },
		);
		expect(rows.map((row) => row.key)).toEqual([
			"provider",
			"model",
			"presetId",
			"params.seed",
			"params.temperature",
			"params.topP",
			"providerOptions.anthropic",
			"providerOptions.openai",
			"extraBody.a",
			"extraBody.z",
			"tools.kagi_search",
			"tools.web_fetch",
			"maxSteps",
		]);
	});

	it("compares presetId only when asked", () => {
		const target = { ...base, presetId: "p2" };
		expect(settingsDiffRows(base, target, { comparePresetId: true })).toEqual([
			{ key: "presetId", base: "p1", target: "p2", kind: "changed" },
		]);
		expect(settingsDiffRows(base, target, { comparePresetId: false })).toEqual(
			[],
		);
	});

	it("leaves out the target's presetId when comparing with a preset", () => {
		const { presetId: _, ...preset } = base;
		expect(settingsDiffRows(preset, base, { comparePresetId: false })).toEqual(
			[],
		);
		expect(settingsDiffRows(preset, base, { comparePresetId: true })).toEqual([
			{ key: "presetId", base: undefined, target: "p1", kind: "added" },
		]);
	});

	it("shows adding and removing a tool without options", () => {
		expect(
			settingsDiffRows(
				base,
				{ ...base, tools: { kagi_search: {} } },
				{ comparePresetId: true },
			),
		).toEqual([
			{
				key: "tools.kagi_search",
				base: undefined,
				target: {},
				kind: "added",
			},
			{
				key: "tools.web_fetch",
				base: {},
				target: undefined,
				kind: "removed",
			},
		]);
	});

	it("makes one row per provider for provider options", () => {
		expect(
			settingsDiffRows(
				{
					...base,
					providerOptions: {
						openai: { reasoningSummary: "auto", store: false },
						anthropic: { a: 1 },
					},
				},
				{
					...base,
					providerOptions: {
						openai: { reasoningSummary: "detailed", store: false },
						anthropic: { a: 1 },
					},
				},
				{ comparePresetId: true },
			),
		).toEqual([
			{
				key: "providerOptions.openai",
				base: { reasoningSummary: "auto", store: false },
				target: { reasoningSummary: "detailed", store: false },
				kind: "changed",
			},
		]);
	});

	it("leaves the system prompt out", () => {
		expect(
			settingsDiffRows(
				base,
				{ ...base, system: "Be verbose." },
				{ comparePresetId: true },
			),
		).toEqual([]);
		const { system: _, ...withoutSystem } = base;
		expect(
			settingsDiffRows(base, withoutSystem, { comparePresetId: true }),
		).toEqual([]);
	});
});

describe("formatSettingsValue", () => {
	it("shows unset values as Unset and others as one-line JSON", () => {
		expect(formatSettingsValue(undefined)).toBe("Unset");
		expect(formatSettingsValue("gpt-5")).toBe('"gpt-5"');
		expect(formatSettingsValue(null)).toBe("null");
		expect(formatSettingsValue({ a: [1, "b"], c: {} })).toBe(
			'{"a":[1,"b"],"c":{}}',
		);
	});
});
