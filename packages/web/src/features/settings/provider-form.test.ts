import { describe, expect, it } from "vitest";
import type { Provider } from "../../api/types.ts";
import {
	describeApiKey,
	emptyProviderForm,
	formFromProvider,
	isProviderFormChanged,
	newProviderForm,
	type ProviderForm,
	providerIdCandidate,
	providerRequests,
	withIdCandidate,
} from "./provider-form.ts";

function form(overrides: Partial<ProviderForm>): ProviderForm {
	return { ...emptyProviderForm(), id: "p", ...overrides };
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
				id: "p",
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
			id: "p",
			name: null,
			type: "openai",
			apiKey: { secret: "p", hasSecret: true },
		};
		expect(providerRequests(formFromProvider(existing), existing, [])).toEqual({
			ok: true,
			requests: {
				id: "p",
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
				id: "p",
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
				id: "p",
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
			requests: { id: "p", secret: undefined, body: { type: "openai" } },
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
				id: "p",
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
					id: " ",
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
				id: "Required",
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
				id: "A provider with this ID already exists",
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
				id: "p",
				secret: undefined,
				body: { type: "chatgpt", models: ["gpt-x"] },
			},
		});
		expect(
			providerRequests(form({ type: "chatgpt", id: "" }), undefined, []),
		).toEqual({ ok: false, errors: { id: "Required" } });

		const existing: Provider = { id: "p", name: null, type: "chatgpt" };
		expect(providerRequests(formFromProvider(existing), existing, [])).toEqual({
			ok: true,
			requests: { id: "p", secret: undefined, body: { type: "chatgpt" } },
		});
	});

	it("keeps the ID of the provider being edited", () => {
		const existing: Provider = { id: "p", name: "Old", type: "google" };
		expect(
			providerRequests(
				{ ...formFromProvider(existing), id: "renamed", name: " New " },
				existing,
				["q"],
			),
		).toMatchObject({
			ok: true,
			requests: { id: "p", body: { name: "New", type: "google" } },
		});
	});

	it("sends the display name only when one is given", () => {
		expect(
			providerRequests(
				form({ name: " Work ", apiKeyMode: "none" }),
				undefined,
				[],
			),
		).toEqual({
			ok: true,
			requests: {
				id: "p",
				secret: undefined,
				body: { name: "Work", type: "openai" },
			},
		});
		expect(
			providerRequests(form({ name: " ", apiKeyMode: "none" }), undefined, []),
		).toMatchObject({ ok: true, requests: { body: { type: "openai" } } });
	});

	it("names the secret after the ID, not the display name", () => {
		expect(
			providerRequests(
				form({ name: "Work", apiKeyMode: "secret", secretValue: "k" }),
				undefined,
				[],
			),
		).toMatchObject({
			ok: true,
			requests: {
				secret: { name: "p", value: "k" },
				body: { apiKey: { secret: "p" } },
			},
		});
	});
});

describe("providerIdCandidate", () => {
	it("makes the ID from the letters and digits of the name", () => {
		expect(providerIdCandidate("Work OpenAI", "openai", [])).toBe(
			"work-openai",
		);
		expect(providerIdCandidate("  Ollama (local) v2! ", "openai", [])).toBe(
			"ollama-local-v2",
		);
		expect(providerIdCandidate("Crème Brûlée", "anthropic", [])).toBe(
			"creme-brulee",
		);
		expect(providerIdCandidate("社内 GPT", "openai", [])).toBe("gpt");
	});

	it("falls back to the type when the name gives nothing", () => {
		expect(providerIdCandidate("社内用", "openai-compatible", [])).toBe(
			"openai-compatible",
		);
		expect(providerIdCandidate("", "chatgpt", [])).toBe("chatgpt");
	});

	it("appends a number while the ID is taken", () => {
		expect(providerIdCandidate("社内用", "openai", ["openai"])).toBe(
			"openai-2",
		);
		expect(
			providerIdCandidate("Work", "openai", ["work", "work-2", "work-4"]),
		).toBe("work-3");
	});
});

describe("withIdCandidate", () => {
	it("lets the ID follow the name and the type until it is typed in", () => {
		const start = newProviderForm(["openai"]);
		expect(start.id).toBe("openai-2");
		const named = withIdCandidate({ ...start, name: "Work" }, ["openai"]);
		expect(named.id).toBe("work");
		expect(
			withIdCandidate({ ...named, name: "社内", type: "google" }, []).id,
		).toBe("google");

		const typed = { ...named, id: "mine", idEdited: true };
		expect(withIdCandidate({ ...typed, name: "Other" }, []).id).toBe("mine");
	});
});

describe("formFromProvider", () => {
	it("never carries a key value", () => {
		const provider: Provider = {
			id: "p",
			name: "Display",
			type: "anthropic",
			baseURL: "https://example.com",
			headers: { A: "1", B: "2" },
			models: ["m1", "m2"],
			apiKey: { secret: "p", hasSecret: true },
		};
		expect(formFromProvider(provider)).toEqual({
			name: "Display",
			id: "p",
			idEdited: true,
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
		expect(
			formFromProvider({ id: "p", name: null, type: "openai" }),
		).toMatchObject({ name: "", apiKeyMode: "none" });
	});
});

describe("isProviderFormChanged", () => {
	it("is false for an ID that only follows the form", () => {
		const opened = newProviderForm([]);
		expect(isProviderFormChanged(opened, opened)).toBe(false);
		// Another provider took the ID meanwhile.
		const moved = withIdCandidate(opened, ["openai"]);
		expect(moved.id).toBe("openai-2");
		expect(isProviderFormChanged(moved, opened)).toBe(false);
		const named = withIdCandidate({ ...opened, name: "Work" }, []);
		expect(isProviderFormChanged(named, opened)).toBe(true);
		const cleared = withIdCandidate({ ...named, name: "" }, []);
		expect(isProviderFormChanged(cleared, opened)).toBe(false);
	});

	it("is true for an ID typed in, until it is put back", () => {
		const opened = newProviderForm([]);
		const typed = { ...opened, id: "mine", idEdited: true };
		expect(isProviderFormChanged(typed, opened)).toBe(true);
		expect(isProviderFormChanged({ ...typed, id: opened.id }, opened)).toBe(
			false,
		);
	});

	it.each([
		{ name: "Work" },
		{ type: "anthropic" },
		{ baseURL: "http://localhost" },
		{ headers: "A: 1" },
		{ models: "m" },
		{ apiKeyMode: "env" },
		{ secretName: "shared" },
		{ secretValue: "sk-1" },
		{ envName: "KEY" },
		{ command: "[]" },
	] as const)("is true for %o", (change) => {
		const opened = formFromProvider({ id: "p", name: null, type: "openai" });
		expect(isProviderFormChanged({ ...opened, ...change }, opened)).toBe(true);
	});
});

describe("describeApiKey", () => {
	it("tells only whether a direct key is set", () => {
		expect(
			describeApiKey({
				id: "p",
				name: null,
				type: "openai",
				apiKey: { secret: "p", hasSecret: true },
			}),
		).toBe("Entered directly: Set");
		expect(
			describeApiKey({
				id: "p",
				name: null,
				type: "openai",
				apiKey: { secret: "p", hasSecret: false },
			}),
		).toBe("Entered directly: Not set");
		expect(
			describeApiKey({
				id: "p",
				name: null,
				type: "openai",
				apiKey: { env: "KEY" },
			}),
		).toBe("Environment variable KEY");
	});
});
