import { describe, expect, it } from "vitest";
import { listModels, mergeModels } from "./models.ts";
import { mockFetch } from "./test-helpers.ts";

function json(body: unknown, status = 200) {
	return { kind: "body" as const, status, body: JSON.stringify(body) };
}

describe("mergeModels", () => {
	it("puts manual models first and fills in display names", () => {
		expect(
			mergeModels(
				[{ id: "a", displayName: "A" }, { id: "b" }, { id: "c" }],
				["c", "custom", "c"],
			),
		).toEqual([
			{ id: "c", manual: true },
			{ id: "custom", manual: true },
			{ id: "a", displayName: "A", manual: false },
			{ id: "b", manual: false },
		]);
	});

	it("gives manual models the display name and reasoning levels of the list", () => {
		expect(
			mergeModels(
				[
					{ id: "a", displayName: "A", reasoningLevels: ["none", "low"] },
					{ id: "b", reasoningLevels: ["high"] },
				],
				["custom", "a"],
			),
		).toEqual([
			{ id: "custom", manual: true },
			{
				id: "a",
				displayName: "A",
				reasoningLevels: ["none", "low"],
				manual: true,
			},
			{ id: "b", reasoningLevels: ["high"], manual: false },
		]);
	});
});

describe("listModels", () => {
	it("lists OpenAI-compatible models and merges manual ones", async () => {
		const { fetch, calls } = mockFetch([
			json({ object: "list", data: [{ id: "llama3" }, { id: "qwen" }] }),
		]);
		const result = await listModels(
			{
				type: "openai-compatible",
				baseURL: "http://localhost:11434/v1/",
				apiKey: "k",
				headers: { "x-extra": "1" },
			},
			["my-model", "qwen"],
			{ fetch },
		);
		expect(result).toEqual({
			models: [
				{ id: "my-model", manual: true },
				{ id: "qwen", manual: true },
				{ id: "llama3", manual: false },
			],
		});
		expect(calls[0]?.url).toBe("http://localhost:11434/v1/models");
		expect(calls[0]?.headers.authorization).toBe("Bearer k");
		expect(calls[0]?.headers["x-extra"]).toBe("1");
	});

	it("lists OpenAI models from the default base URL", async () => {
		const { fetch, calls } = mockFetch([json({ data: [{ id: "gpt-x" }] })]);
		const result = await listModels({ type: "openai", apiKey: "sk" }, [], {
			fetch,
		});
		expect(result.models).toEqual([{ id: "gpt-x", manual: false }]);
		expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
	});

	it("lists the ChatGPT plan's listed models with their display names", async () => {
		const { fetch, calls } = mockFetch([
			json({
				models: [
					{
						slug: "gpt-6.2-sol",
						display_name: "GPT 6.2 Sol",
						visibility: "list",
						context_window: 400000,
					},
					{ slug: "gpt-internal", display_name: "Hidden", visibility: "hide" },
					{ slug: "gpt-5.6-sol", visibility: "list" },
				],
			}),
		]);
		const result = await listModels(
			{
				type: "chatgpt",
				baseURL: "https://api.openai.com/v1",
				apiKey: "access-token",
			},
			["gpt-manual", "gpt-5.6-sol"],
			{ fetch },
		);
		expect(result).toEqual({
			models: [
				{ id: "gpt-manual", manual: true },
				{ id: "gpt-5.6-sol", manual: true },
				{ id: "gpt-6.2-sol", displayName: "GPT 6.2 Sol", manual: false },
			],
		});
		expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
		expect(calls[0]?.headers.authorization).toBe("Bearer access-token");
	});

	async function chatgptModels(...models: object[]) {
		const { fetch } = mockFetch([
			json({
				models: models.map((model, i) => ({
					slug: `gpt-${i}`,
					visibility: "list",
					...model,
				})),
			}),
		]);
		return listModels({ type: "chatgpt", apiKey: "access-token" }, [], {
			fetch,
		});
	}

	it("gives the ChatGPT plan's models the reasoning levels the API takes", async () => {
		const levels = (...efforts: string[]) => ({
			default_reasoning_level: "low",
			supported_reasoning_levels: efforts.map((effort) => ({
				effort,
				description: `The ${effort} level`,
			})),
		});
		expect(
			await chatgptModels(
				levels("persistent", "ultra", "max", "xhigh", "high", "medium", "low"),
				levels("low", "medium"),
			),
		).toEqual({
			models: [
				{
					id: "gpt-0",
					reasoningLevels: ["none", "low", "medium", "high", "xhigh", "max"],
					manual: false,
				},
				{
					id: "gpt-1",
					reasoningLevels: ["none", "low", "medium"],
					manual: false,
				},
			],
		});
	});

	it.each([
		["missing", {}],
		["null", { supported_reasoning_levels: null }],
		["not a list", { supported_reasoning_levels: { low: true } }],
		["a list of names", { supported_reasoning_levels: ["low", "high"] }],
		["without efforts", { supported_reasoning_levels: [{ level: "low" }] }],
		["empty", { supported_reasoning_levels: [] }],
		[
			"all unknown",
			{
				supported_reasoning_levels: [
					{ effort: "ultra" },
					{ effort: "persistent" },
				],
			},
		],
	])(
		"lists the ChatGPT plan's models when their reasoning levels are %s",
		async (_, model) => {
			expect(await chatgptModels(model)).toEqual({
				models: [{ id: "gpt-0", manual: false }],
			});
		},
	);

	it("follows Anthropic pagination", async () => {
		const { fetch, calls } = mockFetch([
			json({
				data: [{ id: "claude-a", display_name: "Claude A", type: "model" }],
				has_more: true,
				last_id: "claude-a",
			}),
			json({
				data: [{ id: "claude-b", display_name: "Claude B", type: "model" }],
				has_more: false,
				last_id: "claude-b",
			}),
		]);
		const result = await listModels(
			{ type: "anthropic", apiKey: "sk-ant" },
			["claude-manual"],
			{ fetch },
		);
		expect(result.models).toEqual([
			{ id: "claude-manual", manual: true },
			{ id: "claude-a", displayName: "Claude A", manual: false },
			{ id: "claude-b", displayName: "Claude B", manual: false },
		]);
		expect(calls.map((call) => call.url)).toEqual([
			"https://api.anthropic.com/v1/models?limit=1000",
			"https://api.anthropic.com/v1/models?limit=1000&after_id=claude-a",
		]);
		expect(calls[0]?.headers["x-api-key"]).toBe("sk-ant");
		expect(calls[0]?.headers["anthropic-version"]).toBe("2023-06-01");
	});

	it("lists Google models that support generateContent", async () => {
		const { fetch, calls } = mockFetch([
			json({
				models: [
					{
						name: "models/gemini-x",
						displayName: "Gemini X",
						supportedGenerationMethods: ["generateContent", "countTokens"],
					},
					{
						name: "models/embedding-y",
						supportedGenerationMethods: ["embedContent"],
					},
				],
				nextPageToken: "next",
			}),
			json({ models: [{ name: "models/gemini-z" }] }),
		]);
		const result = await listModels({ type: "google", apiKey: "g" }, [], {
			fetch,
		});
		expect(result.models).toEqual([
			{ id: "gemini-x", displayName: "Gemini X", manual: false },
			{ id: "gemini-z", manual: false },
		]);
		expect(calls[1]?.url).toBe(
			"https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=next",
		);
		expect(calls[0]?.headers["x-goog-api-key"]).toBe("g");
	});

	it("returns the manual models with an error when the list API fails", async () => {
		const errorBody = { error: { message: "Invalid API key" } };
		const { fetch } = mockFetch([json(errorBody, 401)]);
		const result = await listModels({ type: "openai", apiKey: "bad" }, ["m"], {
			fetch,
		});
		expect(result).toEqual({
			models: [{ id: "m", manual: true }],
			error: {
				code: "authentication_failed",
				message: "Model list request failed with HTTP 401",
				status: 401,
				details: errorBody,
				retryable: false,
			},
		});
	});

	it("reports network errors", async () => {
		const { fetch } = mockFetch([
			{ kind: "network-error", error: new TypeError("fetch failed") },
		]);
		const result = await listModels({ type: "openai" }, [], { fetch });
		expect(result.error).toMatchObject({
			code: "network_error",
			retryable: true,
		});
	});

	it("requires a baseURL for OpenAI-compatible providers", async () => {
		const result = await listModels({ type: "openai-compatible" }, ["m"]);
		expect(result).toEqual({
			models: [{ id: "m", manual: true }],
			error: {
				code: "invalid_config",
				message: "openai-compatible providers require a baseURL",
				retryable: false,
			},
		});
	});
});
