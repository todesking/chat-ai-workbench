import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchFunction } from "@caw/core";
import {
	ConfigSchema,
	ConversationSchema,
	GenerationSchema,
	ModelListSchema,
	PostMessagesResultSchema,
	ProviderSchema,
	ProviderTypeSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	type TestContext,
} from "../test-helpers.ts";

let t: TestContext;

beforeEach(() => {
	t = createTestContext();
});

afterEach(async () => {
	await t.close();
});

function readJson(name: string): unknown {
	return JSON.parse(readFileSync(join(t.dataDir, name), "utf8"));
}

const configFile = () => ConfigSchema.parse(readJson("config.json"));

describe("providers", () => {
	it("lists, creates, replaces and deletes providers in config.json", async () => {
		expect(
			await expectJson(
				t.request("/api/providers"),
				200,
				ProviderSchema.array(),
			),
		).toEqual([
			{
				id: "mock",
				name: null,
				type: "openai-compatible",
				baseURL: "http://llm.test/v1",
			},
		]);

		const created = await expectJson(
			t.json("PUT", "/api/providers/claude", {
				type: "anthropic",
				apiKey: { env: "ANTHROPIC_API_KEY" },
				models: ["claude-x"],
			}),
			200,
			ProviderSchema,
		);
		expect(created).toEqual({
			id: "claude",
			name: null,
			type: "anthropic",
			apiKey: { env: "ANTHROPIC_API_KEY" },
			models: ["claude-x"],
		});
		expect(configFile().providers).toEqual({
			mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
			claude: {
				type: "anthropic",
				apiKey: { env: "ANTHROPIC_API_KEY" },
				models: ["claude-x"],
			},
		});

		await expectJson(
			t.json("PUT", "/api/providers/claude", {
				type: "anthropic",
				apiKey: { command: ["pass", "anthropic"] },
				headers: { "x-extra": "1" },
			}),
			200,
			ProviderSchema,
		);
		expect(configFile().providers).toMatchObject({
			claude: {
				type: "anthropic",
				apiKey: { command: ["pass", "anthropic"] },
				headers: { "x-extra": "1" },
			},
		});

		const res = await t.request("/api/providers/claude", { method: "DELETE" });
		expect(res.status).toBe(204);
		expect(Object.keys(configFile().providers)).toEqual(["mock"]);
		await expectError(
			t.request("/api/providers/claude", { method: "DELETE" }),
			404,
			"not_found",
		);
	});

	it("saves and returns the display name apart from the ID", async () => {
		const created = await expectJson(
			t.json("PUT", "/api/providers/work-openai", {
				name: "Work OpenAI",
				type: "openai",
				apiKey: { secret: "work-openai" },
			}),
			200,
			ProviderSchema,
		);
		expect(created).toEqual({
			id: "work-openai",
			name: "Work OpenAI",
			type: "openai",
			apiKey: { secret: "work-openai", hasSecret: false },
			supportsCompaction: true,
		});
		expect(configFile().providers["work-openai"]).toEqual({
			name: "Work OpenAI",
			type: "openai",
			apiKey: { secret: "work-openai" },
		});
		const listed = await expectJson(
			t.request("/api/providers"),
			200,
			ProviderSchema.array(),
		);
		expect(listed.find((p) => p.id === "work-openai")?.name).toBe(
			"Work OpenAI",
		);

		// Saving without a name removes it; the ID stays.
		const renamed = await expectJson(
			t.json("PUT", "/api/providers/work-openai", { type: "openai" }),
			200,
			ProviderSchema,
		);
		expect(renamed).toMatchObject({ id: "work-openai", name: null });
		expect(configFile().providers["work-openai"]).toEqual({ type: "openai" });

		await expectError(
			t.json("PUT", "/api/providers/work-openai", {
				name: "",
				type: "openai",
			}),
			400,
			"validation_error",
		);
	});

	it("returns what a type declares about the generation settings", async () => {
		const saved = await expectJson(
			t.json("PUT", "/api/providers/plan", { type: "chatgpt" }),
			200,
			ProviderSchema,
		);
		for (const type of ["anthropic", "openai", "google"]) {
			await expectJson(
				t.json("PUT", `/api/providers/${type}`, { type }),
				200,
				ProviderSchema,
			);
		}
		const listed = await expectJson(
			t.request("/api/providers"),
			200,
			ProviderSchema.array(),
		);
		expect(listed.map((p) => p.type).toSorted()).toEqual(
			ProviderTypeSchema.options.toSorted(),
		);
		for (const provider of listed) {
			if (provider.type === "chatgpt") continue;
			expect(provider).not.toHaveProperty("supportedParams");
			expect(provider).not.toHaveProperty("options");
			expect(provider.supportsCompaction).toBe(
				provider.type === "openai" ? true : undefined,
			);
		}

		const choice = (...values: string[]) => ({
			type: "string",
			enum: values,
			description: expect.stringMatching(/./),
		});
		expect(saved).toEqual({
			id: "plan",
			name: null,
			type: "chatgpt",
			supportedParams: ["reasoning"],
			options: {
				namespace: "openai",
				schema: {
					type: "object",
					properties: {
						textVerbosity: choice("low", "medium", "high"),
						reasoningSummary: choice("auto", "concise", "detailed"),
						reasoningContext: choice("current_turn", "all_turns"),
						serviceTier: choice("priority"),
					},
				},
			},
			supportsCompaction: true,
		});
		expect(listed.find((p) => p.id === "plan")).toEqual(saved);
		expect(configFile().providers.plan).toEqual({ type: "chatgpt" });
	});

	it("allows deleting a provider that presets still refer to", async () => {
		const res = await t.request("/api/providers/mock", { method: "DELETE" });
		expect(res.status).toBe(204);
		expect(configFile()).toMatchObject({
			providers: {},
			presets: [{ id: "preset-1", settings: { provider: "mock" } }],
		});
	});

	it("rejects invalid provider definitions", async () => {
		const error = await expectError(
			t.json("PUT", "/api/providers/bad", { type: "nope" }),
			400,
			"validation_error",
		);
		expect(error.details?.target).toBe("json");
		await expectError(
			t.json("PUT", "/api/providers/bad", {
				type: "openai",
				apiKey: { secret: "a", env: "B" },
			}),
			400,
			"validation_error",
		);
		await expectError(
			t.json("PUT", "/api/providers/__proto__", { type: "openai" }),
			400,
			"validation_error",
		);
		const chatgpt = await expectError(
			t.json("PUT", "/api/providers/bad", {
				type: "chatgpt",
				baseURL: "https://example.com/v1",
			}),
			400,
			"validation_error",
		);
		expect(chatgpt.details?.issues).toEqual([
			{
				code: "custom",
				path: ["baseURL"],
				message: "chatgpt providers cannot have baseURL",
			},
		]);
		expect(Object.keys(configFile().providers)).toEqual(["mock"]);
	});
});

describe("secrets", () => {
	const SECRET = "sk-test-very-secret-value";

	it("stores secrets without ever returning them", async () => {
		await expectJson(
			t.json("PUT", "/api/providers/openai", {
				type: "openai",
				apiKey: { secret: "openai-key" },
			}),
			200,
			ProviderSchema,
		).then((p) =>
			expect(p.apiKey).toEqual({ secret: "openai-key", hasSecret: false }),
		);

		const put = await t.json("PUT", "/api/secrets/openai-key", {
			value: SECRET,
		});
		expect(put.status).toBe(204);
		expect(await put.text()).toBe("");
		expect(readJson("secrets.json")).toEqual({ "openai-key": SECRET });
		expect(statSync(join(t.dataDir, "secrets.json")).mode & 0o777).toBe(0o600);
		expect(JSON.stringify(configFile())).not.toContain(SECRET);

		const providers = await expectJson(
			t.request("/api/providers"),
			200,
			ProviderSchema.array(),
		);
		expect(providers.find((p) => p.id === "openai")?.apiKey).toEqual({
			secret: "openai-key",
			hasSecret: true,
		});

		const del = await t.request("/api/secrets/openai-key", {
			method: "DELETE",
		});
		expect(del.status).toBe(204);
		expect(readJson("secrets.json")).toEqual({});
		await expectError(
			t.request("/api/secrets/openai-key", { method: "DELETE" }),
			404,
			"not_found",
		);
		const after = await expectJson(
			t.request("/api/providers"),
			200,
			ProviderSchema.array(),
		);
		expect(after.find((p) => p.id === "openai")?.apiKey).toEqual({
			secret: "openai-key",
			hasSecret: false,
		});
	});

	it("never includes secret values in any response", async () => {
		const responses: Response[] = [];
		const send = async (res: Promise<Response>) => {
			responses.push(await res);
		};
		await send(
			t.json("PUT", "/api/providers/mock", {
				type: "openai-compatible",
				baseURL: "http://llm.test/v1",
				apiKey: { secret: "k" },
			}),
		);
		await send(t.json("PUT", "/api/secrets/k", { value: SECRET }));
		await send(
			t.json("PUT", "/api/providers/second", {
				type: "openai",
				apiKey: { secret: "k" },
			}),
		);
		for (const path of [
			"/api/secrets",
			"/api/secrets/k",
			"/api/providers",
			"/api/providers/mock",
			"/api/presets",
			"/api/config/app",
			"/api/config/status",
			"/api/openapi.json",
		]) {
			await send(t.request(path));
		}
		await send(
			t.json("PATCH", "/api/config/app", { ui: { submitKey: "enter" } }),
		);
		await send(t.request("/api/backup", { method: "POST" }));

		expect(responses[0]?.status).toBe(200);
		expect(responses[1]?.status).toBe(204);
		expect(responses[5]?.status).toBe(200);
		for (const res of responses) {
			expect(await res.text()).not.toContain(SECRET);
		}
		expect(readJson("secrets.json")).toEqual({ k: SECRET });
	});

	it("does not echo a malformed secrets.json in errors", async () => {
		const leaked = /sk-proj|SECRET/;
		await t.json("PUT", "/api/providers/mock", {
			type: "openai-compatible",
			baseURL: "http://llm.test/v1",
			apiKey: { secret: "openai" },
		});
		writeFileSync(
			join(t.dataDir, "secrets.json"),
			`{"openai": 'sk-proj-SECRETabcdef123456'}`,
			{ mode: 0o600 },
		);

		for (const res of [
			t.request("/api/providers"),
			t.request("/api/providers/mock/models"),
			t.json("PUT", "/api/secrets/openai", { value: "new" }),
			t.request("/api/secrets/openai", { method: "DELETE" }),
		]) {
			const response = await res;
			expect(await response.clone().text()).not.toMatch(leaked);
			const error = await expectError(response, 409, "secrets_invalid");
			expect(error.message).toContain("secrets.json");
		}

		const conversation = await expectJson(
			t.json("POST", "/api/conversations", {}),
			201,
			ConversationSchema,
		);
		const posted = await expectJson(
			t.json("POST", `/api/conversations/${conversation.id}/messages`, {
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "hi" }] },
				generate: {},
			}),
			201,
			PostMessagesResultSchema,
		);
		const generationId = posted.generation?.id ?? "";
		await t.runner.wait(generationId);
		const res = await t.request(`/api/generations/${generationId}`);
		const text = await res.clone().text();
		const generation = await expectJson(res, 200, GenerationSchema);
		expect(generation.error?.code).toBe("invalid_config");
		expect(text).not.toMatch(leaked);
	});

	it("validates the secret", async () => {
		await expectError(
			t.json("PUT", "/api/secrets/k", { value: "" }),
			400,
			"validation_error",
		);
		await expectError(
			t.json("PUT", "/api/secrets/k", { value: "x", extra: 1 }),
			400,
			"validation_error",
		);
		await expectError(
			t.json("PUT", "/api/secrets/__proto__", { value: "x" }),
			400,
			"validation_error",
		);
		expect(readJson("secrets.json")).toEqual({});
	});
});

type FetchCall = { url: string; headers: Headers };

function mockFetch(
	respond: (call: FetchCall) => Response,
): FetchFunction & { calls: FetchCall[] } {
	const calls: FetchCall[] = [];
	const fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const call = {
			url: input instanceof Request ? input.url : String(input),
			headers: new Headers(init?.headers),
		};
		calls.push(call);
		return respond(call);
	};
	return Object.assign(fetch, { calls });
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

describe("GET /api/providers/:name/models", () => {
	const SECRET = "sk-models-secret";

	async function setUp(fetch: FetchFunction, models?: string[]) {
		await t.close();
		t = createTestContext({ app: { fetch } });
		await t.json("PUT", "/api/providers/oa", {
			type: "openai-compatible",
			baseURL: "http://llm.test/v1",
			apiKey: { secret: "oa-key" },
			...(models === undefined ? {} : { models }),
		});
		await t.json("PUT", "/api/secrets/oa-key", { value: SECRET });
	}

	it("lists the provider's models merged with the manual ones", async () => {
		const fetch = mockFetch(() =>
			jsonResponse({ data: [{ id: "remote-1" }, { id: "manual-1" }] }),
		);
		await setUp(fetch, ["manual-1"]);

		const res = await t.request("/api/providers/oa/models");
		const text = await res.clone().text();
		expect(
			await expectJson(Promise.resolve(res), 200, ModelListSchema),
		).toEqual({
			models: [
				{ id: "manual-1", manual: true },
				{ id: "remote-1", manual: false },
			],
		});
		expect(text).not.toContain(SECRET);
		expect(fetch.calls).toHaveLength(1);
		expect(fetch.calls[0]?.url).toBe("http://llm.test/v1/models");
		expect(fetch.calls[0]?.headers.get("authorization")).toBe(
			`Bearer ${SECRET}`,
		);
	});

	it("returns list API failures in the error envelope without the key", async () => {
		const fetch = mockFetch(() =>
			jsonResponse(
				{ error: { message: `Incorrect API key provided: ${SECRET}` } },
				401,
			),
		);
		await setUp(fetch, ["manual-1"]);
		const invalidate = vi.spyOn(t.providers, "invalidate");

		const res = await t.request("/api/providers/oa/models");
		expect(await res.clone().text()).not.toContain(SECRET);
		const error = await expectError(
			Promise.resolve(res),
			502,
			"authentication_failed",
		);
		expect(error.details).toEqual({
			status: 401,
			retryable: false,
			response: {
				error: { message: "Incorrect API key provided: [REDACTED]" },
			},
			models: [{ id: "manual-1", manual: true }],
		});
		expect(invalidate).toHaveBeenCalledWith("oa");
	});

	it("runs a key command again after the key is rejected", async () => {
		const fetch = mockFetch((call) =>
			call.headers.get("authorization") === "Bearer key-1"
				? jsonResponse({ error: { message: "expired" } }, 401)
				: jsonResponse({ data: [{ id: "remote-1" }] }),
		);
		await t.close();
		t = createTestContext({ app: { fetch } });
		await t.json("PUT", "/api/providers/oa", {
			type: "openai-compatible",
			baseURL: "http://llm.test/v1",
			apiKey: {
				command: [
					process.execPath,
					"-e",
					`const fs = require("node:fs"); const p = process.argv[1];
					 const n = Number(fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "0") + 1;
					 fs.writeFileSync(p, String(n)); console.log("key-" + n);`,
					join(t.dataDir, "key-count"),
				],
			},
		});

		await expectError(
			t.request("/api/providers/oa/models"),
			502,
			"authentication_failed",
		);
		expect(
			await expectJson(
				t.request("/api/providers/oa/models"),
				200,
				ModelListSchema,
			),
		).toEqual({ models: [{ id: "remote-1", manual: false }] });
		expect(fetch.calls.map((c) => c.headers.get("authorization"))).toEqual([
			"Bearer key-1",
			"Bearer key-2",
		]);
	});

	it("refreshes the ChatGPT access token after the list is rejected", async () => {
		const fetch = mockFetch((call) =>
			call.headers.get("authorization") === "Bearer access-1"
				? jsonResponse(
						{
							error: {
								message: "Invalid user",
								type: "invalid_request_error",
								code: "subscription_sharing_invalid_user",
							},
						},
						401,
					)
				: jsonResponse({
						models: [
							{
								slug: "gpt-6.2-sol",
								display_name: "GPT 6.2 Sol",
								visibility: "list",
								supported_reasoning_levels: [
									{ effort: "low", description: "Fast" },
									{ effort: "ultra", description: "Delegates" },
								],
							},
							{ slug: "gpt-hidden", visibility: "hide" },
						],
					}),
		);
		let token = "access-1";
		const refreshes: string[] = [];
		await t.close();
		t = createTestContext({
			app: { fetch },
			chatgptAuth: {
				getAccessToken: async () => token,
				requestRefresh: (provider) => {
					refreshes.push(provider);
					token = "access-2";
				},
			},
		});
		await t.json("PUT", "/api/providers/g", {
			type: "chatgpt",
			models: ["gpt-manual"],
		});

		const res = await t.request("/api/providers/g/models");
		expect(await res.clone().text()).not.toContain("access-1");
		await expectError(Promise.resolve(res), 502, "authentication_failed");
		expect(refreshes).toEqual(["g"]);
		expect(
			await expectJson(
				t.request("/api/providers/g/models"),
				200,
				ModelListSchema,
			),
		).toEqual({
			models: [
				{ id: "gpt-manual", manual: true },
				{
					id: "gpt-6.2-sol",
					displayName: "GPT 6.2 Sol",
					manual: false,
					reasoningLevels: ["none", "low"],
				},
			],
		});
		expect(fetch.calls.map((c) => c.url)).toEqual([
			"https://api.openai.com/v1/models",
			"https://api.openai.com/v1/models",
		]);
		expect(fetch.calls.map((c) => c.headers.get("authorization"))).toEqual([
			"Bearer access-1",
			"Bearer access-2",
		]);
	});

	it("reports network failures", async () => {
		await setUp(async () => {
			throw new TypeError("fetch failed");
		});
		const invalidate = vi.spyOn(t.providers, "invalidate");
		await expectError(
			t.request("/api/providers/oa/models"),
			502,
			"network_error",
		);
		expect(invalidate).not.toHaveBeenCalled();
	});

	it("returns the manual models when the key cannot be resolved", async () => {
		const fetch = mockFetch(() => jsonResponse({ data: [] }));
		await setUp(fetch, ["manual-1"]);
		const models = [{ id: "manual-1", manual: true }];

		await t.request("/api/secrets/oa-key", { method: "DELETE" });
		const missing = await expectError(
			t.request("/api/providers/oa/models"),
			409,
			"api_key_unavailable",
		);
		expect(missing.details).toEqual({ reason: "secret-not-found", models });

		await t.json("PUT", "/api/providers/plan", {
			type: "chatgpt",
			models: ["manual-1"],
		});
		const signedOut = await expectError(
			t.request("/api/providers/plan/models"),
			409,
			"api_key_unavailable",
		);
		expect(signedOut.details).toEqual({ reason: "chatgpt-signed-out", models });

		writeFileSync(join(t.dataDir, "secrets.json"), `{"oa-key": '${SECRET}'}`, {
			mode: 0o600,
		});
		const res = await t.request("/api/providers/oa/models");
		expect(await res.clone().text()).not.toContain(SECRET);
		const unreadable = await expectError(
			Promise.resolve(res),
			409,
			"secrets_invalid",
		);
		expect(unreadable.details).toEqual({ models });
		expect(fetch.calls).toHaveLength(0);
	});

	it("reports unknown providers, missing keys and invalid configs", async () => {
		const fetch = mockFetch(() => jsonResponse({ data: [] }));
		await setUp(fetch);
		await expectError(
			t.request("/api/providers/missing/models"),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/providers/constructor/models"),
			404,
			"not_found",
		);

		await t.request("/api/secrets/oa-key", { method: "DELETE" });
		const error = await expectError(
			t.request("/api/providers/oa/models"),
			409,
			"api_key_unavailable",
		);
		expect(error.details).toEqual({ reason: "secret-not-found", models: [] });

		await t.json("PUT", "/api/providers/nobase", {
			type: "openai-compatible",
		});
		await expectError(
			t.request("/api/providers/nobase/models"),
			409,
			"invalid_config",
		);
		expect(fetch.calls).toHaveLength(0);
	});
});
