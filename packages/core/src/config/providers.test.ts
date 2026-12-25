import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppEvent, Config, ProviderConfig } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatGptAuth, ChatGptAuthError } from "../chatgpt/oauth.ts";
import { CHATGPT_TOKEN_URL } from "../chatgpt/oauth-client.ts";
import {
	type ChatGptAuthSource,
	Providers,
	type ProvidersOptions,
} from "./providers.ts";
import { ConfigStore } from "./store.ts";

let tmp: string;
let dataDir: string;
let stores: ConfigStore[];
let warnings: string[];

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-providers-"));
	dataDir = join(tmp, "data");
	stores = [];
	warnings = [];
});

afterEach(() => {
	for (const store of stores) store.close();
	rmSync(tmp, { recursive: true, force: true });
});

const logger = { warn: (message: string) => warnings.push(message) };

function open(options: Omit<ProvidersOptions, "config"> = {}) {
	const store = ConfigStore.open({
		dataDir,
		env: {},
		homeDir: join(tmp, "home"),
		watch: false,
		logger,
	});
	stores.push(store);
	const providers = new Providers({
		config: store,
		env: {},
		logger,
		...options,
	});
	return { store, providers };
}

function writeConfig(config: Config): void {
	open().store.close();
	writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
}

async function apiKey(
	providers: Providers,
	name: string,
): Promise<string | undefined> {
	return (await providers.resolve(name)).apiKey;
}

// Prints "<prefix><n>", where n counts the runs.
function countingCommand(prefix = "cmd-"): string[] {
	return [
		process.execPath,
		"-e",
		`const fs = require("node:fs"); const p = process.argv[1];
		 const n = Number(fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "0") + 1;
		 fs.writeFileSync(p, String(n)); console.log(process.argv[2] + n);`,
		join(tmp, `count-${prefix}`),
		prefix,
	];
}

describe("Providers secrets", () => {
	it("creates secrets.json readable only by the owner", () => {
		const { store } = open();
		expect(statSync(store.paths.secretsPath).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(store.paths.secretsPath, "utf8"))).toEqual(
			{},
		);
		expect(warnings).toEqual([]);
	});

	it("manages secrets without exposing their values", () => {
		const { store, providers } = open();
		providers.setSecret("main", "sk-test");
		expect(providers.hasSecret("main")).toBe(true);
		expect(providers.hasSecret("other")).toBe(false);
		expect(providers.listSecretNames()).toEqual(["main"]);
		expect(statSync(store.paths.secretsPath).mode & 0o777).toBe(0o600);
		expect(JSON.stringify(store.getConfig())).not.toContain("sk-test");
		expect(providers.deleteSecret("main")).toBe(true);
		expect(providers.hasSecret("main")).toBe(false);
	});

	it("reports changed secrets", () => {
		const events: AppEvent[] = [];
		const { providers } = open({
			events: { publish: (event) => events.push(event) },
		});
		providers.setSecret("main", "sk-test");
		expect(events).toEqual([{ type: "config" }]);
		expect(providers.deleteSecret("main")).toBe(true);
		expect(events).toHaveLength(2);
		expect(providers.deleteSecret("main")).toBe(false);
		expect(() => providers.setSecret("__proto__", "x")).toThrow();
		expect(events).toHaveLength(2);
	});
});

describe("Providers resolution", () => {
	it("copies the connection settings and the resolved key", async () => {
		writeConfig({
			providers: {
				o: {
					type: "openai-compatible",
					baseURL: "http://localhost:11434/v1",
					headers: { "x-test": "1" },
					apiKey: { env: "KEY" },
				},
			},
			presets: [],
		});
		const { providers } = open({ env: { KEY: "k" } });
		expect(await providers.resolve("o")).toEqual({
			type: "openai-compatible",
			baseURL: "http://localhost:11434/v1",
			headers: { "x-test": "1" },
			apiKey: "k",
		});
	});

	it("resolves API keys for configured providers", async () => {
		const command = countingCommand();
		const { providers } = open({ env: { MY_KEY: "env-value" } });
		providers.setSecret("s", "secret-value");
		await providers.put("secret", {
			type: "anthropic",
			apiKey: { secret: "s" },
		});
		await providers.put("env", { type: "openai", apiKey: { env: "MY_KEY" } });
		await providers.put("cmd", { type: "google", apiKey: { command } });
		await providers.put("local", { type: "openai-compatible" });

		expect(await apiKey(providers, "secret")).toBe("secret-value");
		expect(await apiKey(providers, "env")).toBe("env-value");
		expect(await apiKey(providers, "cmd")).toBe("cmd-1");
		expect(await apiKey(providers, "cmd")).toBe("cmd-1");
		providers.invalidate("cmd");
		expect(await apiKey(providers, "cmd")).toBe("cmd-2");
		expect(await apiKey(providers, "cmd")).toBe("cmd-2");
		expect(await apiKey(providers, "local")).toBeUndefined();
		await expect(providers.resolve("missing")).rejects.toMatchObject({
			code: "provider-not-found",
		});
		await expect(providers.resolve("constructor")).rejects.toMatchObject({
			code: "provider-not-found",
		});
		providers.deleteSecret("s");
		await expect(providers.resolve("secret")).rejects.toMatchObject({
			code: "secret-not-found",
		});
	});

	it("runs the key command again after the provider is saved or deleted", async () => {
		const command = countingCommand();
		const { providers } = open();
		await providers.put("cmd", { type: "google", apiKey: { command } });
		// Shares the command (and so its cached key) with "cmd".
		await providers.put("same", { type: "google", apiKey: { command } });
		expect(await apiKey(providers, "same")).toBe("cmd-1");
		expect(await apiKey(providers, "cmd")).toBe("cmd-1");

		// Saved again unchanged.
		await providers.put("cmd", { type: "google", apiKey: { command } });
		expect(await apiKey(providers, "same")).toBe("cmd-2");

		// Switched away from the command.
		await providers.put("cmd", { type: "google", apiKey: { env: "NONE" } });
		expect(await apiKey(providers, "same")).toBe("cmd-3");

		await providers.put("cmd", { type: "google", apiKey: { command } });
		expect(await apiKey(providers, "same")).toBe("cmd-4");
		expect(await providers.delete("cmd")).toBe(true);
		expect(await apiKey(providers, "same")).toBe("cmd-5");
		expect(await providers.delete("cmd")).toBe(false);
		expect(await apiKey(providers, "same")).toBe("cmd-5");
	});

	it("ignores invalidation of providers without a key command", async () => {
		const { providers } = open({ env: { MY_KEY: "env-value" } });
		await providers.put("env", { type: "openai", apiKey: { env: "MY_KEY" } });
		await providers.put("local", { type: "openai-compatible" });
		providers.invalidate("env");
		providers.invalidate("local");
		providers.invalidate("missing");
		providers.invalidate("constructor");
		expect(await apiKey(providers, "env")).toBe("env-value");
	});
});

describe("Providers tool API keys", () => {
	it("resolves a tool's key from a secret or the environment", async () => {
		writeConfig({
			providers: {},
			presets: [],
			tools: {
				secret_tool: { apiKey: { secret: "kagi" } },
				env_tool: { apiKey: { env: "TOOL_KEY" } },
				keyless: {},
			},
		});
		const { providers } = open({ env: { TOOL_KEY: "env-value" } });
		providers.setSecret("kagi", "secret-value");
		expect(await providers.resolveToolApiKey("secret_tool")).toBe(
			"secret-value",
		);
		expect(await providers.resolveToolApiKey("env_tool")).toBe("env-value");
	});

	it("resolves to undefined for tools without a key", async () => {
		writeConfig({ providers: {}, presets: [], tools: { keyless: {} } });
		const { providers } = open();
		expect(await providers.resolveToolApiKey("keyless")).toBeUndefined();
		expect(await providers.resolveToolApiKey("missing")).toBeUndefined();
		expect(await providers.resolveToolApiKey("constructor")).toBeUndefined();
		writeConfig({ providers: {}, presets: [] });
		expect(await open().providers.resolveToolApiKey("any")).toBeUndefined();
	});

	it("fails with the key error when the key cannot be resolved", async () => {
		writeConfig({
			providers: {},
			presets: [],
			tools: { t: { apiKey: { env: "UNSET" } } },
		});
		const { providers } = open();
		await expect(providers.resolveToolApiKey("t")).rejects.toMatchObject({
			name: "ApiKeyError",
			code: "env-not-set",
		});
	});

	it("runs the key command again after invalidateToolApiKey", async () => {
		const command = countingCommand();
		writeConfig({
			providers: {},
			presets: [],
			tools: { t: { apiKey: { command } } },
		});
		const { providers } = open();
		expect(await providers.resolveToolApiKey("t")).toBe("cmd-1");
		expect(await providers.resolveToolApiKey("t")).toBe("cmd-1");
		providers.invalidateToolApiKey("t");
		expect(await providers.resolveToolApiKey("t")).toBe("cmd-2");
		providers.invalidateToolApiKey("missing");
		expect(await providers.resolveToolApiKey("t")).toBe("cmd-2");
	});
});

describe("Providers model lists", () => {
	it("lists the models with the resolved key and runs the key command again after a rejection", async () => {
		const command = countingCommand();
		const authorizations: (string | null)[] = [];
		const { providers } = open();
		await providers.put("o", {
			type: "openai",
			apiKey: { command },
			models: ["manual"],
		});
		const fetch = async (
			_input: string | URL | Request,
			init?: RequestInit,
		) => {
			const authorization = new Headers(init?.headers).get("authorization");
			authorizations.push(authorization);
			return authorization === "Bearer cmd-1"
				? Response.json({ error: { message: "bad key" } }, { status: 401 })
				: Response.json({ data: [{ id: "remote" }] });
		};

		const rejected = await providers.listModels("o", { fetch });
		expect(rejected).toMatchObject({
			models: [{ id: "manual", manual: true }],
			error: { code: "authentication_failed" },
			apiKey: "cmd-1",
		});
		expect(await providers.listModels("o", { fetch })).toEqual({
			models: [
				{ id: "manual", manual: true },
				{ id: "remote", manual: false },
			],
			apiKey: "cmd-2",
		});
		expect(authorizations).toEqual(["Bearer cmd-1", "Bearer cmd-2"]);
		await expect(providers.listModels("missing")).rejects.toMatchObject({
			code: "provider-not-found",
		});
	});

	it("lists the manual models when the key cannot be resolved", async () => {
		const { store, providers } = open();
		const fetch = async () => {
			throw new Error("unexpected request");
		};
		const connection: ProviderConfig = { type: "openai", models: ["manual"] };
		const models = [{ id: "manual", manual: true }];

		await providers.put("env", { ...connection, apiKey: { env: "UNSET" } });
		expect(await providers.listModels("env", { fetch })).toEqual({
			models,
			keyError: expect.objectContaining({ code: "env-not-set" }),
		});

		await providers.put("secret", { ...connection, apiKey: { secret: "s" } });
		writeFileSync(store.paths.secretsPath, "not JSON", { mode: 0o600 });
		expect(await providers.listModels("secret", { fetch })).toEqual({
			models,
			keyError: expect.objectContaining({ name: "SecretsFileError" }),
		});
	});

	it("keeps the cached key after other failures", async () => {
		const command = countingCommand();
		const { providers } = open();
		await providers.put("o", { type: "openai", apiKey: { command } });
		const fetch = async () => {
			throw new TypeError("fetch failed");
		};
		expect(await providers.listModels("o", { fetch })).toMatchObject({
			error: { code: "network_error" },
		});
		expect(await apiKey(providers, "o")).toBe("cmd-1");
	});
});

describe("Providers ChatGPT sign-ins", () => {
	function signedInAccount(accessToken: string) {
		return {
			clientId: "oaiapp_1",
			subject: "user-1",
			email: "user@example.com",
			status: "signed-in",
			idToken: "id-token",
			accessToken,
			refreshToken: "refresh-1",
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0,
			scopes: ["chatgpt.tokens.use.direct"],
			savedAt: 0,
		};
	}

	async function openWithAuth() {
		const authPath = join(tmp, "chatgpt-auth.json");
		writeFileSync(
			authPath,
			JSON.stringify({
				hostId: "urn:uuid:host",
				providers: {
					g: signedInAccount("access-1"),
					expired: { clientId: "oaiapp_2", status: "needs-sign-in" },
				},
			}),
			{ mode: 0o600 },
		);
		const requests: string[] = [];
		const auth = new ChatGptAuth({
			path: authPath,
			logger,
			fetch: async (input, init) => {
				requests.push(`${String(input)} ${String(init?.body)}`);
				return Response.json({
					access_token: "access-2",
					refresh_token: "refresh-2",
					expires_in: 3600,
				});
			},
		});
		const { providers } = open({ chatgptAuth: auth });
		for (const name of ["g", "expired", "new"]) {
			await providers.put(name, { type: "chatgpt" });
		}
		return { providers, requests };
	}

	// Records the sign-ins removed; `fail` makes the removal throw.
	function fakeAuth(options: { fail?: boolean } = {}) {
		const removed: string[] = [];
		const auth: ChatGptAuthSource = {
			getAccessToken: async () => "access",
			requestRefresh: () => {},
			remove: async (name) => {
				removed.push(name);
				if (options.fail) throw new Error("revocation failed");
				return true;
			},
		};
		return { auth, removed };
	}

	it("connects chatgpt providers to the OpenAI API", async () => {
		const { auth } = fakeAuth();
		const { providers } = open({ chatgptAuth: auth });
		await providers.put("g", { type: "chatgpt", models: ["gpt-manual"] });
		expect(await providers.resolve("g")).toEqual({
			type: "chatgpt",
			baseURL: "https://api.openai.com/v1",
			apiKey: "access",
		});
	});

	it("resolves the access token from the ChatGPT sign-in", async () => {
		const { providers, requests } = await openWithAuth();
		expect(await apiKey(providers, "g")).toBe("access-1");
		expect(requests).toEqual([]);

		// A rejected token is refreshed before the next use.
		providers.invalidate("g");
		expect(await apiKey(providers, "g")).toBe("access-2");
		expect(requests).toEqual([
			expect.stringMatching(
				new RegExp(`^${CHATGPT_TOKEN_URL} .*grant_type=refresh_token`),
			),
		]);
		expect(await apiKey(providers, "g")).toBe("access-2");
		expect(requests).toHaveLength(1);
	});

	it("asks to sign in when the provider has no valid sign-in", async () => {
		const { providers } = await openWithAuth();
		await expect(providers.resolve("new")).rejects.toMatchObject({
			name: "ApiKeyError",
			code: "chatgpt-signed-out",
			message:
				'Provider "new" is not signed in to ChatGPT. Sign in with ChatGPT in Settings → Providers.',
		});
		await expect(providers.resolve("expired")).rejects.toMatchObject({
			name: "ApiKeyError",
			code: "chatgpt-needs-sign-in",
			message:
				'The ChatGPT sign-in of provider "expired" is no longer valid. Sign in with ChatGPT again in Settings → Providers.',
		});
	});

	it("names the provider by its display name in sign-in errors", async () => {
		const errors = [
			new ChatGptAuthError("signed-out", "signed out"),
			new ChatGptAuthError("needs-sign-in", "expired"),
			new ChatGptAuthError(
				"refresh-failed",
				'Failed to refresh ... for provider "g": HTTP 500',
				"HTTP 500",
			),
		];
		const auth: ChatGptAuthSource = {
			getAccessToken: async () => {
				const error = errors.shift();
				if (error === undefined) throw new Error("no more errors");
				throw error;
			},
			requestRefresh: () => {},
			remove: async () => true,
		};
		const { providers } = open({ chatgptAuth: auth });
		await providers.put("g", { name: "My plan", type: "chatgpt" });
		await expect(providers.resolve("g")).rejects.toMatchObject({
			code: "chatgpt-signed-out",
			message:
				'Provider "My plan" is not signed in to ChatGPT. Sign in with ChatGPT in Settings → Providers.',
		});
		await expect(providers.resolve("g")).rejects.toMatchObject({
			code: "chatgpt-needs-sign-in",
			message:
				'The ChatGPT sign-in of provider "My plan" is no longer valid. Sign in with ChatGPT again in Settings → Providers.',
		});
		await expect(providers.resolve("g")).rejects.toMatchObject({
			code: "chatgpt-refresh-failed",
			message:
				'Failed to refresh the ChatGPT access token for provider "My plan": HTTP 500',
		});
	});

	it("fails without a ChatGPT sign-in manager", async () => {
		const { providers } = open();
		await providers.put("g", { type: "chatgpt" });
		await expect(providers.resolve("g")).rejects.toMatchObject({
			name: "ApiKeyError",
			code: "chatgpt-unavailable",
		});
		providers.invalidate("g");
		expect(await providers.delete("g")).toBe(true);
	});

	it("removes the sign-in when a chatgpt provider is deleted", async () => {
		const { auth, removed } = fakeAuth();
		const { store, providers } = open({ chatgptAuth: auth });
		await providers.put("g", { type: "chatgpt" });
		await providers.put("o", { type: "openai" });
		expect(await providers.delete("o")).toBe(true);
		expect(await providers.delete("missing")).toBe(false);
		expect(removed).toEqual([]);

		expect(await providers.delete("g")).toBe(true);
		expect(removed).toEqual(["g"]);
		expect(store.getConfig().providers).toEqual({});
	});

	it("removes the sign-in when the type changes from chatgpt", async () => {
		const { auth, removed } = fakeAuth();
		const { store, providers } = open({ chatgptAuth: auth });
		await providers.put("g", { type: "chatgpt" });
		await providers.put("g", { type: "chatgpt", models: ["x"] });
		await providers.put("g", { name: "Renamed", type: "chatgpt" });
		await providers.put("o", { type: "openai" });
		await providers.put("o", { type: "chatgpt" });
		expect(removed).toEqual([]);

		await providers.put("g", { type: "openai" });
		expect(removed).toEqual(["g"]);
		expect(store.getConfig().providers.g).toEqual({ type: "openai" });
	});

	it("changes the provider even if the sign-in cannot be removed", async () => {
		const { auth, removed } = fakeAuth({ fail: true });
		const { store, providers } = open({ chatgptAuth: auth });
		await providers.put("g", { type: "chatgpt" });
		await providers.put("h", { type: "chatgpt" });

		await providers.put("g", { type: "anthropic" });
		expect(await providers.delete("h")).toBe(true);
		expect(removed).toEqual(["g", "h"]);
		expect(store.getConfig().providers).toEqual({ g: { type: "anthropic" } });
		expect(warnings).toEqual([
			'Failed to remove the ChatGPT sign-in of provider "g": revocation failed',
			'Failed to remove the ChatGPT sign-in of provider "h": revocation failed',
		]);
	});

	it("leaves the sign-in alone when the change fails", async () => {
		const { auth, removed } = fakeAuth();
		const { store, providers } = open({ chatgptAuth: auth });
		await providers.put("g", { type: "chatgpt" });
		writeFileSync(store.paths.configPath, "{ broken");
		await expect(providers.put("g", { type: "openai" })).rejects.toMatchObject({
			code: "config-invalid",
		});
		await expect(providers.delete("g")).rejects.toMatchObject({
			code: "config-invalid",
		});
		expect(removed).toEqual([]);
	});
});
