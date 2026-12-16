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
import type { Config } from "../shared/config.ts";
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
	it("creates the data directory, default config and schema", () => {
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

	it("loads providers without a display name as they are", () => {
		const first = open();
		const raw = JSON.stringify({
			providers: {
				plain: { type: "openai", apiKey: { secret: "plain" } },
				named: { name: "Named", type: "anthropic" },
			},
			presets: [],
		});
		writeFileSync(first.paths.configPath, raw);
		first.close();
		const store = open();
		expect(store.getLoadError()).toBeNull();
		expect(store.getConfig().providers).toEqual({
			plain: { type: "openai", apiKey: { secret: "plain" } },
			named: { name: "Named", type: "anthropic" },
		});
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

	it("reloads a config file that is deleted and created again", async () => {
		const store = open({ watch: true, watchDebounceMs: 20 });
		const written = waitFor(
			store,
			(e) => e.type === "change" && e.config.defaultPresetId === "a",
		);
		writeJson(store.paths.configPath, { ...validConfig, defaultPresetId: "a" });
		await written;

		const deleted = waitFor(
			store,
			(e) => e.type === "error" && e.error.kind === "missing",
		);
		rmSync(store.paths.configPath);
		await deleted;
		expect(store.getConfig().defaultPresetId).toBe("a");

		const recreated = waitFor(
			store,
			(e) => e.type === "change" && e.config.defaultPresetId === "b",
		);
		writeJson(store.paths.configPath, { ...validConfig, defaultPresetId: "b" });
		await recreated;
		expect(store.getLoadError()).toBeNull();

		const edited = waitFor(
			store,
			(e) => e.type === "change" && e.config.defaultPresetId === "c",
		);
		writeJson(store.paths.configPath, { ...validConfig, defaultPresetId: "c" });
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

	it("sets and removes the default options of tools", () => {
		const store = open();
		store.setToolOptions("web_fetch", { maxLength: 100 });
		store.setToolOptions("kagi_search", { limit: 3 });
		expect(store.getConfig().tools).toEqual({
			web_fetch: { options: { maxLength: 100 } },
			kagi_search: { options: { limit: 3 } },
		});

		writeJson(store.paths.configPath, {
			...store.getConfig(),
			tools: {
				...store.getConfig().tools,
				kagi_search: {
					apiKey: { env: "KAGI" },
					options: { limit: 3 },
				},
			},
		});
		store.setToolOptions("kagi_search", { limit: 5 });
		expect(store.getConfig().tools?.kagi_search).toEqual({
			apiKey: { env: "KAGI" },
			options: { limit: 5 },
		});

		expect(store.setToolOptions("kagi_search", null)).toBe(true);
		expect(store.getConfig().tools?.kagi_search).toEqual({
			apiKey: { env: "KAGI" },
		});
		expect(store.setToolOptions("kagi_search", null)).toBe(false);

		store.setToolOptions("web_fetch", null);
		expect(store.getConfig().tools).toEqual({
			kagi_search: { apiKey: { env: "KAGI" } },
		});
		writeJson(store.paths.configPath, { providers: {}, presets: [] });
		store.setToolOptions("web_fetch", { maxLength: 1 });
		store.setToolOptions("web_fetch", null);
		expect(readJson(store.paths.configPath)).not.toHaveProperty("tools");
		expect(() => store.setToolOptions("__proto__", {})).toThrow(
			expect.objectContaining({ code: "validation" }),
		);
	});

	it("reports changes of tool options to subscribers", () => {
		const store = open();
		const events: ConfigStoreEvent[] = [];
		store.subscribe((event) => events.push(event));
		store.setToolOptions("web_fetch", { maxLength: 100 });
		expect(events).toEqual([
			{
				type: "change",
				config: expect.objectContaining({
					tools: { web_fetch: { options: { maxLength: 100 } } },
				}),
			},
		]);
	});

	it("does not leak internal state through returned objects", () => {
		const store = open();
		store.getConfig().providers.x = { type: "openai" };
		expect(store.getConfig().providers).toEqual({});
	});
});
