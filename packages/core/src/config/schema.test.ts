import { describe, expect, it } from "vitest";
import {
	ConfigSchema,
	configJsonSchema,
	createDefaultConfig,
	serverPort,
	submitKey,
} from "./schema.ts";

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
			},
			presets: [preset("p1")],
			defaultPresetId: "p1",
			titleGeneration: { presetId: "p1" },
		};
		expect(ConfigSchema.parse(config)).toEqual(config);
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

	it("provides defaults for optional values", () => {
		const config = createDefaultConfig();
		expect(serverPort(config)).toBe(8787);
		expect(submitKey(config)).toBe("mod+enter");
		expect(serverPort({ ...config, server: { port: 1234 } })).toBe(1234);
		expect(submitKey({ ...config, ui: { submitKey: "enter" } })).toBe("enter");
	});
});

describe("configJsonSchema", () => {
	it("describes the config file", () => {
		const schema = configJsonSchema();
		expect(schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
		expect(schema.required).toEqual(["providers", "presets"]);
		expect(Object.keys(schema.properties as object)).toContain(
			"defaultPresetId",
		);
	});

	it("includes the reasoning levels of generation params", () => {
		expect(JSON.stringify(configJsonSchema())).toContain(
			'"enum":["provider-default","none","minimal","low","medium","high","xhigh","max"]',
		);
	});
});
