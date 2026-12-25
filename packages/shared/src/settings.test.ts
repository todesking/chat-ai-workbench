import { describe, expect, it } from "vitest";
import type { JsonValue } from "./json-value.ts";
import {
	applySettingsChanges,
	GenerationParamsSchema,
	type GenerationSettings,
	GenerationSettingsSchema,
	PresetSettingsSchema,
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
			compactThreshold: 200_000,
			elideToolResultsThreshold: 100_000,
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

	it.each([0, -1, 1.5, "8", null])(
		"rejects compactThreshold %j",
		(compactThreshold) => {
			expect(parse({ compactThreshold }).success).toBe(false);
		},
	);

	it.each([0, -1, 1.5, "8", null])(
		"rejects elideToolResultsThreshold %j",
		(elideToolResultsThreshold) => {
			expect(parse({ elideToolResultsThreshold }).success).toBe(false);
		},
	);

	it("is part of the preset settings", () => {
		expect(
			PresetSettingsSchema.parse({
				provider: "p",
				model: "m",
				tools: { web_fetch: {} },
				maxSteps: 3,
				compactThreshold: 1000,
				elideToolResultsThreshold: 2000,
			}),
		).toEqual({
			provider: "p",
			model: "m",
			tools: { web_fetch: {} },
			maxSteps: 3,
			compactThreshold: 1000,
			elideToolResultsThreshold: 2000,
		});
	});
});

describe("GenerationSettingsSchema prefetchUrls", () => {
	const parse = (prefetchUrls: unknown) =>
		GenerationSettingsSchema.safeParse({
			provider: "p",
			model: "m",
			prefetchUrls,
		});

	it.each([
		{ onError: "fail" },
		{ onError: "continue" },
		{ onError: "fail", maxUrls: 1 },
		{ onError: "continue", maxUrls: 10 },
	])("accepts %j", (prefetchUrls) => {
		expect(parse(prefetchUrls).success).toBe(true);
	});

	it.each([
		{},
		{ maxUrls: 3 },
		{ onError: "stop" },
		{ onError: "fail", maxUrls: 0 },
		{ onError: "fail", maxUrls: 1.5 },
		{ onError: "fail", other: 1 },
		null,
		true,
	])("rejects %j", (prefetchUrls) => {
		expect(parse(prefetchUrls).success).toBe(false);
	});

	it("is part of the preset settings and changed by merge patches", () => {
		const preset = PresetSettingsSchema.parse({
			provider: "p",
			model: "m",
			prefetchUrls: { onError: "fail" },
		});
		expect(preset.prefetchUrls).toEqual({ onError: "fail" });
		const changed = applySettingsChanges(preset, {
			prefetchUrls: { onError: "continue", maxUrls: 2 },
		});
		expect(changed.prefetchUrls).toEqual({ onError: "continue", maxUrls: 2 });
		expect(
			applySettingsChanges(changed, { prefetchUrls: null }).prefetchUrls,
		).toBeUndefined();
		expect(() =>
			applySettingsChanges(changed, { prefetchUrls: { onError: null } }),
		).toThrow(SettingsError);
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
