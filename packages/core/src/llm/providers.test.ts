import { describe, expect, it } from "vitest";
import type { Config } from "../config/schema.ts";
import { resolveProvider } from "./providers.ts";

function store(config: Config, apiKey: string | undefined) {
	return {
		getConfig: () => structuredClone(config),
		resolveApiKey: async () => apiKey,
	};
}

describe("resolveProvider", () => {
	it("copies the connection settings and the resolved key", async () => {
		const config: Config = {
			providers: {
				o: {
					type: "openai-compatible",
					baseURL: "http://localhost:11434/v1",
					headers: { "x-test": "1" },
				},
			},
			presets: [],
		};
		expect(await resolveProvider(store(config, "k"), "o")).toEqual({
			type: "openai-compatible",
			baseURL: "http://localhost:11434/v1",
			headers: { "x-test": "1" },
			apiKey: "k",
		});
	});

	it("connects chatgpt providers to the OpenAI API", async () => {
		const config: Config = {
			providers: { g: { type: "chatgpt", models: ["gpt-manual"] } },
			presets: [],
		};
		expect(await resolveProvider(store(config, "access-token"), "g")).toEqual({
			type: "chatgpt",
			baseURL: "https://api.openai.com/v1",
			apiKey: "access-token",
		});
	});
});
