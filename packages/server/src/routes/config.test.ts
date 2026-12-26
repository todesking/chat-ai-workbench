import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createConversation } from "@caw/core/testing";
import {
	AppSettingsSchema,
	BackupResultSchema,
	ConfigSchema,
	ConfigStatusSchema,
	ProviderSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

const configPath = () => join(t.dataDir, "config.json");
const configFile = () =>
	ConfigSchema.parse(JSON.parse(readFileSync(configPath(), "utf8")));

describe("GET /api/config/status", () => {
	it("reports no error for a valid config", async () => {
		expect(
			await expectJson(
				t.request("/api/config/status"),
				200,
				ConfigStatusSchema,
			),
		).toEqual({ configPath: configPath(), error: null });
	});

	it("reports load errors while keeping the last valid config", async () => {
		writeFileSync(configPath(), "{ not json");
		const parse = await expectJson(
			t.request("/api/config/status"),
			200,
			ConfigStatusSchema,
		);
		expect(parse.error?.kind).toBe("parse");

		writeFileSync(
			configPath(),
			JSON.stringify({ providers: { x: { type: "nope" } }, presets: [] }),
		);
		const schema = await expectJson(
			t.request("/api/config/status"),
			200,
			ConfigStatusSchema,
		);
		expect(schema.error).toMatchObject({
			kind: "schema",
			issues: [{ path: ["providers", "x", "type"] }],
		});

		const providers = await expectJson(
			t.request("/api/providers"),
			200,
			ProviderSchema.array(),
		);
		expect(providers.map((p) => p.id)).toEqual(["mock"]);

		const error = await expectError(
			t.json("PUT", "/api/providers/other", { type: "openai" }),
			409,
			"config_invalid",
		);
		expect(error.details?.issues?.[0]?.path).toEqual([
			"providers",
			"x",
			"type",
		]);
		await expectError(
			t.json("PATCH", "/api/config/app", { defaultPresetId: null }),
			409,
			"config_invalid",
		);
		expect(readFileSync(configPath(), "utf8")).toContain('"nope"');

		writeFileSync(configPath(), JSON.stringify(t.config));
		expect(
			await expectJson(
				t.request("/api/config/status"),
				200,
				ConfigStatusSchema,
			),
		).toMatchObject({ error: null });
	});
});

describe("/api/config/app", () => {
	it("returns the app settings with the effective submit key", async () => {
		expect(
			await expectJson(t.request("/api/config/app"), 200, AppSettingsSchema),
		).toEqual({
			defaultPresetId: "preset-1",
			titleGeneration: null,
			ui: { submitKey: "mod+enter" },
		});
	});

	it("updates and removes settings in config.json", async () => {
		const updated = await expectJson(
			t.json("PATCH", "/api/config/app", {
				titleGeneration: { presetId: "preset-1" },
				ui: { submitKey: "enter" },
			}),
			200,
			AppSettingsSchema,
		);
		expect(updated).toEqual({
			defaultPresetId: "preset-1",
			titleGeneration: { presetId: "preset-1" },
			ui: { submitKey: "enter" },
		});
		expect(configFile()).toMatchObject({
			defaultPresetId: "preset-1",
			titleGeneration: { presetId: "preset-1" },
			ui: { submitKey: "enter" },
		});

		const removed = await expectJson(
			t.json("PATCH", "/api/config/app", {
				defaultPresetId: null,
				ui: null,
			}),
			200,
			AppSettingsSchema,
		);
		expect(removed).toEqual({
			defaultPresetId: null,
			titleGeneration: { presetId: "preset-1" },
			ui: { submitKey: "mod+enter" },
		});
		const config = configFile();
		expect(config.defaultPresetId).toBeUndefined();
		expect(config.ui).toBeUndefined();
		expect(config.titleGeneration).toEqual({ presetId: "preset-1" });
	});

	it("rejects invalid settings", async () => {
		await expectError(
			t.json("PATCH", "/api/config/app", { ui: { submitKey: "shift" } }),
			400,
			"validation_error",
		);
		await expectError(
			t.json("PATCH", "/api/config/app", { server: { port: 1 } }),
			400,
			"validation_error",
		);
		expect(configFile()).toEqual(t.config);
	});
});

describe("POST /api/backup", () => {
	it("writes a database backup and returns its path", async () => {
		createConversation(t.db, { title: "Backed up" });

		const { path } = await expectJson(
			t.request("/api/backup", { method: "POST" }),
			201,
			BackupResultSchema,
		);
		expect(dirname(path)).toBe(join(t.dataDir, "backups"));
		expect(existsSync(path)).toBe(true);
		const copy = new DatabaseSync(path, { readOnly: true });
		try {
			expect(copy.prepare("SELECT title FROM conversations").all()).toEqual([
				{ title: "Backed up" },
			]);
		} finally {
			copy.close();
		}

		const second = await expectJson(
			t.request("/api/backup", { method: "POST" }),
			201,
			BackupResultSchema,
		);
		expect(second.path).not.toBe(path);
		expect(existsSync(second.path)).toBe(true);
	});
});
