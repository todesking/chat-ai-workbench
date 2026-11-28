import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHATGPT_TOKEN_URL, ChatGptAuth } from "../chatgpt/oauth.ts";
import type { Config } from "./schema.ts";
import {
	ConfigStore,
	type ConfigStoreEvent,
	type ConfigStoreOptions,
} from "./store.ts";

let tmp: string;
let dataDir: string;
let stores: ConfigStore[];
let warnings: string[];

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-store-"));
	dataDir = join(tmp, "data");
	stores = [];
	warnings = [];
});

afterEach(() => {
	for (const store of stores) store.close();
	rmSync(tmp, { recursive: true, force: true });
});

function open(options: ConfigStoreOptions = {}): ConfigStore {
	const store = ConfigStore.open({
		dataDir,
		env: {},
		homeDir: join(tmp, "home"),
		watch: false,
		logger: { warn: (message) => warnings.push(message) },
		...options,
	});
	stores.push(store);
	return store;
}

function readJson(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path: string, value: unknown): void {
	writeFileSync(path, JSON.stringify(value));
}

const validConfig: Config = {
	providers: { local: { type: "openai-compatible", baseURL: "http://x" } },
	presets: [],
};

function waitFor(
	store: ConfigStore,
	predicate: (event: ConfigStoreEvent) => boolean,
	timeoutMs = 3000,
): Promise<ConfigStoreEvent> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			unsubscribe();
			reject(new Error("Timed out waiting for config event"));
		}, timeoutMs);
		const unsubscribe = store.subscribe((event) => {
			if (!predicate(event)) return;
			clearTimeout(timer);
			unsubscribe();
			resolve(event);
		});
	});
}

describe("ConfigStore initialization", () => {
	it("creates the data directory, default config, schema and secrets", () => {
		const store = open();
		const paths = store.paths;
		expect(paths.dataDir).toBe(dataDir);
		expect(readFileSync(paths.configPath, "utf8")).toBe(
			'{\n  "$schema": "./config.schema.json",\n  "providers": {},\n  "presets": []\n}\n',
		);
		expect(store.getConfig()).toEqual({
			$schema: "./config.schema.json",
			providers: {},
			presets: [],
		});
		expect(store.getLoadError()).toBeNull();
		expect(readJson(paths.schemaPath)).toMatchObject({
			$schema: "http://json-schema.org/draft-07/schema#",
		});
		expect(statSync(paths.secretsPath).mode & 0o777).toBe(0o600);
		expect(readJson(paths.secretsPath)).toEqual({});
		expect(warnings).toEqual([]);
	});

	it("loads an existing config without rewriting it", () => {
		const first = open();
		const raw = JSON.stringify(validConfig);
		writeFileSync(first.paths.configPath, raw);
		first.close();
		const store = open();
		expect(store.getConfig()).toEqual(validConfig);
		expect(readFileSync(store.paths.configPath, "utf8")).toBe(raw);
	});

	it("references the schema relative to an overridden config path", () => {
		const store = open({ configPath: join(tmp, "elsewhere", "config.json") });
		expect(store.getConfig().$schema).toBe("../data/config.schema.json");
	});

	it("falls back to defaults and reports an error when the config is invalid at startup", () => {
		open().close();
		writeFileSync(join(dataDir, "config.json"), "{ invalid");
		const store = open();
		expect(store.getConfig().providers).toEqual({});
		expect(store.getLoadError()?.kind).toBe("parse");
		expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe(
			"{ invalid",
		);
	});
});

describe("ConfigStore external edits", () => {
	it("keeps the last valid config on a JSON parse error", () => {
		const store = open();
		writeJson(store.paths.configPath, validConfig);
		store.reload();
		expect(store.getConfig()).toEqual(validConfig);

		writeFileSync(store.paths.configPath, '{ "providers": ');
		store.reload();
		expect(store.getConfig()).toEqual(validConfig);
		const error = store.getLoadError();
		expect(error?.kind).toBe("parse");
		expect(error?.message).toContain("config.json");
	});

	it("keeps the last valid config on a schema violation", () => {
		const store = open();
		writeJson(store.paths.configPath, validConfig);
		store.reload();

		writeJson(store.paths.configPath, {
			providers: { bad: { type: "unknown" } },
			presets: [],
		});
		store.reload();
		expect(store.getConfig()).toEqual(validConfig);
		const error = store.getLoadError();
		expect(error?.kind).toBe("schema");
		expect(error?.issues?.[0]?.path).toEqual(["providers", "bad", "type"]);
	});

	it("recovers once the file is fixed", () => {
		const store = open();
		writeFileSync(store.paths.configPath, "nope");
		store.reload();
		expect(store.getLoadError()).not.toBeNull();
		writeJson(store.paths.configPath, validConfig);
		store.reload();
		expect(store.getLoadError()).toBeNull();
		expect(store.getConfig()).toEqual(validConfig);
	});

	it("keeps the last valid config when the file is deleted", () => {
		const store = open();
		writeJson(store.paths.configPath, validConfig);
		store.reload();
		rmSync(store.paths.configPath);
		store.reload();
		expect(store.getConfig()).toEqual(validConfig);
		expect(store.getLoadError()?.kind).toBe("missing");
		store.putProvider("other", { type: "openai" });
		expect(readJson(store.paths.configPath)).toEqual({
			...validConfig,
			providers: { ...validConfig.providers, other: { type: "openai" } },
		});
		expect(store.getLoadError()).toBeNull();
	});

	it("refuses to overwrite an invalid file", () => {
		const store = open();
		writeFileSync(store.paths.configPath, "{ broken");
		expect(() => store.putProvider("x", { type: "openai" })).toThrow(
			expect.objectContaining({ code: "config-invalid" }),
		);
		expect(readFileSync(store.paths.configPath, "utf8")).toBe("{ broken");
	});

	it("picks up external edits made just before a mutation", () => {
		const store = open();
		writeJson(store.paths.configPath, validConfig);
		store.putProvider("other", { type: "openai" });
		expect(Object.keys(store.getConfig().providers)).toEqual([
			"local",
			"other",
		]);
	});

	it("detects changes through the file watcher", async () => {
		const store = open({ watch: true, watchDebounceMs: 20 });
		const changed = waitFor(store, (e) => e.type === "change");
		writeJson(store.paths.configPath, validConfig);
		const event = await changed;
		expect(event.type === "change" && event.config).toEqual(validConfig);

		const failed = waitFor(store, (e) => e.type === "error");
		writeFileSync(store.paths.configPath, "{");
		const errorEvent = await failed;
		expect(errorEvent.type === "error" && errorEvent.error.kind).toBe("parse");
		expect(store.getConfig()).toEqual(validConfig);
		expect(store.getLoadError()?.kind).toBe("parse");
	});

	it("keeps watching after the file is replaced by rename", async () => {
		const store = open({ watch: true, watchDebounceMs: 20 });
		const replaced = waitFor(
			store,
			(e) => e.type === "change" && e.config.defaultPresetId === "a",
		);
		const tmpPath = join(dataDir, "config.json.tmp");
		writeJson(tmpPath, { ...validConfig, defaultPresetId: "a" });
		renameSync(tmpPath, store.paths.configPath);
		await replaced;

		const edited = waitFor(
			store,
			(e) => e.type === "change" && e.config.defaultPresetId === "b",
		);
		writeJson(store.paths.configPath, { ...validConfig, defaultPresetId: "b" });
		await edited;
	});

	it("follows a symlinked config file", async () => {
		mkdirSync(join(tmp, "dotfiles"));
		const real = join(tmp, "dotfiles", "config.json");
		writeJson(real, validConfig);
		mkdirSync(dataDir);
		symlinkSync(real, join(dataDir, "config.json"));
		const store = open({ watch: true, watchDebounceMs: 20 });
		expect(store.getConfig()).toEqual(validConfig);

		store.putProvider("other", { type: "openai" });
		expect(lstatSync(store.paths.configPath).isSymbolicLink()).toBe(true);
		expect(readJson(real)).toMatchObject({
			providers: { other: { type: "openai" } },
		});

		const edited = waitFor(
			store,
			(e) => e.type === "change" && e.config.defaultPresetId === "x",
		);
		writeJson(real, { ...validConfig, defaultPresetId: "x" });
		await edited;
	});

	it("does not reload after its own writes", async () => {
		const store = open({ watch: true, watchDebounceMs: 20 });
		const events: ConfigStoreEvent[] = [];
		store.subscribe((event) => events.push(event));
		store.putProvider("a", { type: "openai" });
		store.putProvider("b", { type: "anthropic" });
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(events.map((e) => e.type)).toEqual(["change", "change"]);

		const external = waitFor(store, (e) => e.type === "change");
		writeJson(store.paths.configPath, validConfig);
		await external;
		expect(store.getConfig()).toEqual(validConfig);
	});
});

describe("ConfigStore mutations", () => {
	it("writes atomically with 2-space indentation", () => {
		const store = open();
		const before = statSync(store.paths.configPath).ino;
		store.putProvider("a", { type: "anthropic", apiKey: { secret: "a" } });
		const raw = readFileSync(store.paths.configPath, "utf8");
		expect(raw).toBe(`${JSON.stringify(store.getConfig(), null, 2)}\n`);
		expect(raw).toContain('\n  "providers": {\n    "a": {');
		expect(statSync(store.paths.configPath).ino).not.toBe(before);
		expect(readdirSync(dataDir).sort()).toEqual([
			"config.json",
			"config.schema.json",
			"secrets.json",
		]);
	});

	it("adds, updates and deletes providers", () => {
		const store = open();
		expect(store.putProvider("a", { type: "anthropic" })).toBeUndefined();
		expect(
			store.putProvider("a", { type: "anthropic", models: ["m"] }),
		).toEqual({ type: "anthropic" });
		expect(store.getConfig().providers).toEqual({
			a: { type: "anthropic", models: ["m"] },
		});
		expect(store.deleteProvider("a")).toEqual({
			type: "anthropic",
			models: ["m"],
		});
		expect(store.deleteProvider("a")).toBeUndefined();
		expect(readJson(store.paths.configPath)).toMatchObject({ providers: {} });
	});

	it("rejects invalid values without touching the file", () => {
		const store = open();
		const raw = readFileSync(store.paths.configPath, "utf8");
		expect(() =>
			// @ts-expect-error invalid provider type
			store.putProvider("a", { type: "nope" }),
		).toThrow(expect.objectContaining({ code: "validation" }));
		expect(() => store.putProvider("", { type: "openai" })).toThrow(
			expect.objectContaining({ code: "validation" }),
		);
		expect(readFileSync(store.paths.configPath, "utf8")).toBe(raw);
		expect(store.getConfig().providers).toEqual({});
	});

	it("adds, updates and deletes presets", () => {
		const store = open();
		const settings = { provider: "a", model: "m" };
		const preset = store.addPreset({ name: "P", settings });
		expect(preset.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(preset.id[14]).toBe("7");
		expect(store.getConfig().presets).toEqual([preset]);

		const updated = store.updatePreset(preset.id, { name: "Q" });
		expect(updated).toEqual({ id: preset.id, name: "Q", settings });
		const updated2 = store.updatePreset(preset.id, {
			settings: { provider: "b", model: "n", system: "s" },
		});
		expect(updated2.name).toBe("Q");
		expect(store.getConfig().presets[0]?.settings).toEqual({
			provider: "b",
			model: "n",
			system: "s",
		});
		expect(() => store.updatePreset("missing", { name: "x" })).toThrow(
			expect.objectContaining({ code: "preset-not-found" }),
		);

		expect(store.deletePreset(preset.id)).toBe(true);
		expect(store.deletePreset(preset.id)).toBe(false);
		expect(store.getConfig().presets).toEqual([]);
	});

	it("updates app settings", () => {
		const store = open();
		store.updateAppSettings({
			defaultPresetId: "p",
			titleGeneration: { presetId: "t" },
			ui: { submitKey: "enter" },
		});
		expect(store.getConfig()).toMatchObject({
			defaultPresetId: "p",
			titleGeneration: { presetId: "t" },
			ui: { submitKey: "enter" },
		});
		store.updateAppSettings({ defaultPresetId: null, ui: null });
		const config = store.getConfig();
		expect(config.defaultPresetId).toBeUndefined();
		expect(config.ui).toBeUndefined();
		expect(config.titleGeneration).toEqual({ presetId: "t" });
		expect(readJson(store.paths.configPath)).not.toHaveProperty("ui");
	});

	it("does not leak internal state through returned objects", () => {
		const store = open();
		store.getConfig().providers.x = { type: "openai" };
		expect(store.getConfig().providers).toEqual({});
	});
});

describe("ConfigStore secrets and API keys", () => {
	it("manages secrets without exposing their values", () => {
		const store = open();
		store.setSecret("main", "sk-test");
		expect(store.hasSecret("main")).toBe(true);
		expect(store.hasSecret("other")).toBe(false);
		expect(store.listSecretNames()).toEqual(["main"]);
		expect(statSync(store.paths.secretsPath).mode & 0o777).toBe(0o600);
		expect(JSON.stringify(store.getConfig())).not.toContain("sk-test");
		expect(store.deleteSecret("main")).toBe(true);
		expect(store.hasSecret("main")).toBe(false);
	});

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

	it("resolves API keys for configured providers", async () => {
		const command = countingCommand();
		const store = open({ env: { MY_KEY: "env-value" } });
		store.setSecret("s", "secret-value");
		store.putProvider("secret", { type: "anthropic", apiKey: { secret: "s" } });
		store.putProvider("env", { type: "openai", apiKey: { env: "MY_KEY" } });
		store.putProvider("cmd", { type: "google", apiKey: { command } });
		store.putProvider("local", { type: "openai-compatible" });

		expect(await store.resolveApiKey("secret")).toBe("secret-value");
		expect(await store.resolveApiKey("env")).toBe("env-value");
		expect(await store.resolveApiKey("cmd")).toBe("cmd-1");
		expect(await store.resolveApiKey("cmd")).toBe("cmd-1");
		store.invalidateApiKey("cmd");
		expect(await store.resolveApiKey("cmd")).toBe("cmd-2");
		expect(await store.resolveApiKey("cmd")).toBe("cmd-2");
		expect(await store.resolveApiKey("local")).toBeUndefined();
		await expect(store.resolveApiKey("missing")).rejects.toMatchObject({
			code: "provider-not-found",
		});
		store.deleteSecret("s");
		await expect(store.resolveApiKey("secret")).rejects.toMatchObject({
			code: "secret-not-found",
		});
	});

	it("runs the key command again after the provider is saved or deleted", async () => {
		const command = countingCommand();
		const store = open();
		store.putProvider("cmd", { type: "google", apiKey: { command } });
		// Shares the command (and so its cached key) with "cmd".
		store.putProvider("same", { type: "google", apiKey: { command } });
		expect(await store.resolveApiKey("same")).toBe("cmd-1");
		expect(await store.resolveApiKey("cmd")).toBe("cmd-1");

		// Saved again unchanged.
		store.putProvider("cmd", { type: "google", apiKey: { command } });
		expect(await store.resolveApiKey("same")).toBe("cmd-2");

		// Switched away from the command.
		store.putProvider("cmd", { type: "google", apiKey: { env: "NONE" } });
		expect(await store.resolveApiKey("same")).toBe("cmd-3");

		store.putProvider("cmd", { type: "google", apiKey: { command } });
		expect(await store.resolveApiKey("same")).toBe("cmd-4");
		store.deleteProvider("cmd");
		expect(await store.resolveApiKey("same")).toBe("cmd-5");
		expect(store.deleteProvider("cmd")).toBeUndefined();
		expect(await store.resolveApiKey("same")).toBe("cmd-5");
	});

	it("ignores invalidation of providers without a key command", async () => {
		const store = open({ env: { MY_KEY: "env-value" } });
		store.putProvider("env", { type: "openai", apiKey: { env: "MY_KEY" } });
		store.putProvider("local", { type: "openai-compatible" });
		store.invalidateApiKey("env");
		store.invalidateApiKey("local");
		store.invalidateApiKey("missing");
		store.invalidateApiKey("constructor");
		expect(await store.resolveApiKey("env")).toBe("env-value");
	});

	describe("chatgpt providers", () => {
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

		function openWithAuth() {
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
				logger: { warn: (message) => warnings.push(message) },
				fetch: async (input, init) => {
					requests.push(`${String(input)} ${String(init?.body)}`);
					return Response.json({
						access_token: "access-2",
						refresh_token: "refresh-2",
						expires_in: 3600,
					});
				},
			});
			const store = open({ chatgptAuth: auth });
			for (const name of ["g", "expired", "new"]) {
				store.putProvider(name, { type: "chatgpt" });
			}
			return { store, requests };
		}

		it("resolves the access token from the ChatGPT sign-in", async () => {
			const { store, requests } = openWithAuth();
			expect(await store.resolveApiKey("g")).toBe("access-1");
			expect(requests).toEqual([]);

			// A rejected token is refreshed before the next use.
			store.invalidateApiKey("g");
			expect(await store.resolveApiKey("g")).toBe("access-2");
			expect(requests).toEqual([
				expect.stringMatching(
					new RegExp(`^${CHATGPT_TOKEN_URL} .*grant_type=refresh_token`),
				),
			]);
			expect(await store.resolveApiKey("g")).toBe("access-2");
			expect(requests).toHaveLength(1);
		});

		it("asks to sign in when the provider has no valid sign-in", async () => {
			const { store } = openWithAuth();
			await expect(store.resolveApiKey("new")).rejects.toMatchObject({
				name: "ApiKeyError",
				code: "chatgpt-signed-out",
				message:
					'Provider "new" is not signed in to ChatGPT. Sign in with ChatGPT in Settings → Providers.',
			});
			await expect(store.resolveApiKey("expired")).rejects.toMatchObject({
				name: "ApiKeyError",
				code: "chatgpt-needs-sign-in",
				message:
					'The ChatGPT sign-in of provider "expired" is no longer valid. Sign in with ChatGPT again in Settings → Providers.',
			});
		});

		it("fails without a ChatGPT sign-in manager", async () => {
			const store = open();
			store.putProvider("g", { type: "chatgpt" });
			await expect(store.resolveApiKey("g")).rejects.toMatchObject({
				name: "ApiKeyError",
				code: "chatgpt-unavailable",
			});
			store.invalidateApiKey("g");
		});
	});
});
