import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
	ConfigSchema,
	configJsonSchema,
	createDefaultConfig,
	providerLabel,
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

describe("providerLabel", () => {
	it("names a provider by its display name, else by its ID", () => {
		expect(providerLabel("work", { name: "Work", type: "openai" })).toBe(
			"Work",
		);
		expect(providerLabel("work", { type: "openai" })).toBe("work");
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
