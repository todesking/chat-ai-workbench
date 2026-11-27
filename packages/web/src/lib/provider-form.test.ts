import { describe, expect, it } from "vitest";
import type { Provider } from "./api-types.ts";
import {
	describeApiKey,
	emptyProviderForm,
	formFromProvider,
	type ProviderForm,
	providerRequests,
} from "./provider-form.ts";

function form(overrides: Partial<ProviderForm>): ProviderForm {
	return { ...emptyProviderForm(), name: "p", ...overrides };
}

describe("providerRequests", () => {
	it("sends a directly entered key as a secret named after the provider", () => {
		expect(
			providerRequests(
				form({ apiKeyMode: "secret", secretValue: "sk-1" }),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: {
				name: "p",
				secret: { name: "p", value: "sk-1" },
				body: { type: "openai", apiKey: { secret: "p" } },
			},
		});
	});

	it("uses the given secret name", () => {
		const result = providerRequests(
			form({ apiKeyMode: "secret", secretName: "shared", secretValue: "k" }),
			undefined,
			[],
		);
		expect(result).toMatchObject({
			ok: true,
			requests: {
				secret: { name: "shared", value: "k" },
				body: { apiKey: { secret: "shared" } },
			},
		});
	});

	it("requires a key unless the server already holds it", () => {
		expect(
			providerRequests(form({ apiKeyMode: "secret" }), undefined, []),
		).toEqual({ ok: false, errors: { secretValue: "Enter the API key" } });

		const existing: Provider = {
			name: "p",
			type: "openai",
			apiKey: { secret: "p", hasSecret: true },
		};
		expect(providerRequests(formFromProvider(existing), existing, [])).toEqual({
			ok: true,
			requests: {
				name: "p",
				secret: undefined,
				body: { type: "openai", apiKey: { secret: "p" } },
			},
		});
		// Pointing at another secret name needs a key again.
		expect(
			providerRequests(
				{ ...formFromProvider(existing), secretName: "other" },
				existing,
				[],
			),
		).toMatchObject({ ok: false, errors: { secretValue: expect.any(String) } });
	});

	it("refers to an environment variable", () => {
		expect(
			providerRequests(
				form({ apiKeyMode: "env", envName: " OPENAI_API_KEY " }),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: {
				name: "p",
				secret: undefined,
				body: { type: "openai", apiKey: { env: "OPENAI_API_KEY" } },
			},
		});
		expect(
			providerRequests(form({ apiKeyMode: "env" }), undefined, []),
		).toEqual({ ok: false, errors: { envName: "Required" } });
	});

	it("runs a command given as a JSON array", () => {
		expect(
			providerRequests(
				form({ apiKeyMode: "command", command: '["op", "read", "op://x"]' }),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: {
				name: "p",
				secret: undefined,
				body: {
					type: "openai",
					apiKey: { command: ["op", "read", "op://x"] },
				},
			},
		});
		for (const command of ["op read", "[]", '[""]', "[1]", ""]) {
			expect(
				providerRequests(
					form({ apiKeyMode: "command", command }),
					undefined,
					[],
				).ok,
			).toBe(false);
		}
	});

	it("sends no key when none is used, even if one was typed", () => {
		expect(
			providerRequests(
				form({ apiKeyMode: "none", secretValue: "sk-1", envName: "X" }),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: { name: "p", secret: undefined, body: { type: "openai" } },
		});
	});

	it("reads the base URL, headers and models", () => {
		expect(
			providerRequests(
				form({
					type: "openai-compatible",
					apiKeyMode: "none",
					baseURL: " http://localhost:11434/v1 ",
					headers: "X-Org: acme\n\nX-Empty:\n",
					models: "llama\n qwen \nllama\n",
				}),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: {
				name: "p",
				secret: undefined,
				body: {
					type: "openai-compatible",
					baseURL: "http://localhost:11434/v1",
					headers: { "X-Org": "acme", "X-Empty": "" },
					models: ["llama", "qwen"],
				},
			},
		});
	});

	it("reports invalid fields", () => {
		expect(
			providerRequests(
				form({
					name: " ",
					type: "openai-compatible",
					apiKeyMode: "none",
					headers: "no colon",
				}),
				undefined,
				[],
			),
		).toEqual({
			ok: false,
			errors: {
				name: "Required",
				baseURL: "Required for OpenAI-compatible providers",
				headers: 'Expected "Name: value": no colon',
			},
		});
		expect(
			providerRequests(
				form({ apiKeyMode: "none", baseURL: "not a url" }),
				undefined,
				["p"],
			),
		).toEqual({
			ok: false,
			errors: {
				name: "A provider with this name already exists",
				baseURL: "Enter a URL",
			},
		});
	});

	it("sends only the type and models for a ChatGPT provider", () => {
		// Values left over from another type are dropped, typed key included.
		expect(
			providerRequests(
				form({
					type: "chatgpt",
					apiKeyMode: "secret",
					secretValue: "sk-1",
					baseURL: "not a url",
					headers: "no colon",
					models: "gpt-x\n",
				}),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: {
				name: "p",
				secret: undefined,
				body: { type: "chatgpt", models: ["gpt-x"] },
			},
		});
		expect(
			providerRequests(form({ type: "chatgpt", name: "" }), undefined, []),
		).toEqual({ ok: false, errors: { name: "Required" } });

		const existing: Provider = { name: "p", type: "chatgpt" };
		expect(providerRequests(formFromProvider(existing), existing, [])).toEqual(
			{
				ok: true,
				requests: { name: "p", secret: undefined, body: { type: "chatgpt" } },
			},
		);
	});

	it("keeps the name of the provider being edited", () => {
		const existing: Provider = { name: "p", type: "google" };
		expect(
			providerRequests(
				{ ...formFromProvider(existing), name: "renamed" },
				existing,
				["q"],
			),
		).toMatchObject({ ok: true, requests: { name: "p" } });
	});
});

describe("formFromProvider", () => {
	it("never carries a key value", () => {
		const provider: Provider = {
			name: "p",
			type: "anthropic",
			baseURL: "https://example.com",
			headers: { A: "1", B: "2" },
			models: ["m1", "m2"],
			apiKey: { secret: "p", hasSecret: true },
		};
		expect(formFromProvider(provider)).toEqual({
			name: "p",
			type: "anthropic",
			baseURL: "https://example.com",
			headers: "A: 1\nB: 2",
			models: "m1\nm2",
			apiKeyMode: "secret",
			secretName: "p",
			secretValue: "",
			envName: "",
			command: "",
		});
		expect(
			formFromProvider({ ...provider, apiKey: { command: ["a", "b c"] } }),
		).toMatchObject({ apiKeyMode: "command", command: '["a","b c"]' });
		expect(formFromProvider({ name: "p", type: "openai" }).apiKeyMode).toBe(
			"none",
		);
	});
});

describe("describeApiKey", () => {
	it("tells only whether a direct key is set", () => {
		expect(
			describeApiKey({
				name: "p",
				type: "openai",
				apiKey: { secret: "p", hasSecret: true },
			}),
		).toBe("Entered directly: Set");
		expect(
			describeApiKey({
				name: "p",
				type: "openai",
				apiKey: { secret: "p", hasSecret: false },
			}),
		).toBe("Entered directly: Not set");
		expect(
			describeApiKey({ name: "p", type: "openai", apiKey: { env: "KEY" } }),
		).toBe("Environment variable KEY");
	});
});
