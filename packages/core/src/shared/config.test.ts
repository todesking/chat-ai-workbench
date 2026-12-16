import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
	ConfigSchema,
	configJsonSchema,
	createDefaultConfig,
	createPresetPatch,
	getPresetStatus,
	type Preset,
	presetToSettings,
	serverPort,
	submitKey,
} from "./config.ts";
import { applyMergePatch } from "./merge-patch.ts";
import { applySettingsChanges, type GenerationSettings } from "./settings.ts";

const preset = (id: string) => ({
	id,
	name: id,
	settings: { provider: "a", model: "m" },
});

describe("ConfigSchema", () => {
	it("accepts the default config", () => {
		const config = createDefaultConfig("./config.schema.json");
		expect(ConfigSchema.parse(config)).toEqual({
			$schema: "./config.schema.json",
			providers: {},
			presets: [],
		});
	});

	it("accepts a full config", () => {
		const config = {
			server: { port: 9000 },
			ui: { submitKey: "enter" },
			providers: {
				a: { type: "anthropic", apiKey: { secret: "a-key" } },
				o: {
					type: "openai-compatible",
					baseURL: "http://localhost:11434/v1",
					headers: { "X-Test": "1" },
					models: ["llama"],
				},
				e: { type: "openai", apiKey: { env: "OPENAI_API_KEY" } },
				c: { type: "google", apiKey: { command: ["pass", "show", "g"] } },
				g: { type: "chatgpt", models: ["gpt-manual"] },
			},
			presets: [preset("p1")],
			defaultPresetId: "p1",
			titleGeneration: { presetId: "p1" },
			tools: { web_fetch: {} },
		};
		expect(ConfigSchema.parse(config)).toEqual(config);
	});

	it("accepts providers with and without a display name", () => {
		const config = {
			providers: {
				old: { type: "openai" },
				named: { name: "Work OpenAI", type: "openai" },
			},
			presets: [],
		};
		expect(ConfigSchema.parse(config)).toEqual(config);
		expect(
			ConfigSchema.safeParse({
				providers: { a: { name: "", type: "openai" } },
				presets: [],
			}).success,
		).toBe(false);
	});

	it("accepts the three API key sources of a tool", () => {
		for (const apiKey of [
			{ secret: "kagi" },
			{ env: "KAGI_API_KEY" },
			{ command: ["pass", "show", "kagi"] },
		]) {
			const config = {
				providers: {},
				presets: [],
				tools: { kagi_search: { apiKey } },
			};
			expect(ConfigSchema.parse(config)).toEqual(config);
		}
	});

	it("rejects unknown keys and invalid API keys in tool settings", () => {
		for (const tools of [
			{ kagi_search: { apiKey: { secret: "k" }, limit: 5 } },
			{ kagi_search: { apiKey: { secret: "" } } },
			{ kagi_search: { apiKey: { secret: "k", env: "K" } } },
			{ kagi_search: { apiKey: "plain-key" } },
			{ "": {} },
		]) {
			expect(
				ConfigSchema.safeParse({ providers: {}, presets: [], tools }).success,
				JSON.stringify(tools),
			).toBe(false);
		}
	});

	it("rejects invalid configs", () => {
		const bad = [
			{ presets: [] },
			{ providers: {}, presets: [], unknown: 1 },
			{ providers: { a: { type: "nope" } }, presets: [] },
			{
				providers: { a: { type: "openai", apiKey: { env: "X", secret: "Y" } } },
				presets: [],
			},
			{
				providers: { a: { type: "openai", apiKey: { command: [] } } },
				presets: [],
			},
			{ providers: {}, presets: [preset("x"), preset("x")] },
			{
				providers: {},
				presets: [
					{
						...preset("x"),
						settings: { provider: "a", model: "m", presetId: "x" },
					},
				],
			},
			{ providers: {}, presets: [], ui: { submitKey: "shift+enter" } },
		];
		for (const config of bad) {
			expect(
				ConfigSchema.safeParse(config).success,
				JSON.stringify(config),
			).toBe(false);
		}
	});

	it("rejects connection settings on chatgpt providers", () => {
		const result = ConfigSchema.safeParse({
			providers: {
				g: {
					type: "chatgpt",
					baseURL: "https://example.com/v1",
					headers: { "X-Test": "1" },
					apiKey: { secret: "k" },
				},
			},
			presets: [],
		});
		expect(result.success).toBe(false);
		expect(
			result.error?.issues.map((issue) => ({
				path: issue.path,
				message: issue.message,
			})),
		).toEqual([
			{
				path: ["providers", "g", "baseURL"],
				message: "chatgpt providers cannot have baseURL",
			},
			{
				path: ["providers", "g", "headers"],
				message: "chatgpt providers cannot have headers",
			},
			{
				path: ["providers", "g", "apiKey"],
				message: "chatgpt providers cannot have apiKey",
			},
		]);
	});

	it("provides defaults for optional values", () => {
		const config = createDefaultConfig();
		expect(serverPort(config)).toBe(8787);
		expect(submitKey(config)).toBe("mod+enter");
		expect(serverPort({ ...config, server: { port: 1234 } })).toBe(1234);
		expect(submitKey({ ...config, ui: { submitKey: "enter" } })).toBe("enter");
	});
});

describe("configJsonSchema", () => {
	it("matches the recorded schema", async () => {
		await expect(
			`${JSON.stringify(configJsonSchema(), null, "\t")}\n`,
		).toMatchFileSnapshot("./__snapshots__/config.schema.json");
	});

	it("describes the config file", () => {
		const schema = configJsonSchema();
		expect(schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
		expect(schema.required).toEqual(["providers", "presets"]);
		expect(Object.keys(schema.properties as object)).toContain(
			"defaultPresetId",
		);
	});

	it("includes the tools section", () => {
		const { properties } = z
			.object({ properties: z.object({ tools: z.unknown() }) })
			.parse(configJsonSchema());
		const tools = JSON.stringify(properties.tools);
		expect(tools).toContain('"apiKey"');
		expect(tools).toContain('"options"');
		expect(tools).toContain('"additionalProperties":false');
	});

	it("lists the chatgpt provider type", () => {
		expect(JSON.stringify(configJsonSchema())).toContain(
			'"enum":["anthropic","openai","google","openai-compatible","chatgpt"]',
		);
	});

	it("includes the reasoning levels of generation params", () => {
		expect(JSON.stringify(configJsonSchema())).toContain(
			'"enum":["provider-default","none","minimal","low","medium","high","xhigh","max"]',
		);
	});
});

describe("preset helpers", () => {
	const base: GenerationSettings = {
		provider: "anthropic",
		model: "claude-a",
		presetId: "preset-1",
		system: "Be concise.",
		params: { temperature: 0.5, topP: 0.9 },
	};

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
});
