import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigSchema, PresetViewSchema } from "@caw/shared";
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

const configFile = () =>
	ConfigSchema.parse(
		JSON.parse(readFileSync(join(t.dataDir, "config.json"), "utf8")),
	);

const settings = { provider: "mock", model: "model-2", params: { topP: 0.5 } };

describe("presets", () => {
	it("lists, creates, updates and deletes presets in config.json", async () => {
		expect(
			await expectJson(
				t.request("/api/presets"),
				200,
				PresetViewSchema.array(),
			),
		).toEqual(t.config.presets);

		const created = await expectJson(
			t.json("POST", "/api/presets", { name: "Precise", settings }),
			201,
			PresetViewSchema,
		);
		expect(created).toEqual({
			id: expect.any(String),
			name: "Precise",
			settings,
		});
		expect(configFile().presets.at(-1)).toEqual(created);

		const renamed = await expectJson(
			t.json("PATCH", `/api/presets/${created.id}`, { name: "Exact" }),
			200,
			PresetViewSchema,
		);
		expect(renamed).toEqual({ ...created, name: "Exact" });

		const replaced = await expectJson(
			t.json("PATCH", `/api/presets/${created.id}`, {
				settings: { provider: "mock", model: "model-3" },
			}),
			200,
			PresetViewSchema,
		);
		expect(replaced.settings).toEqual({ provider: "mock", model: "model-3" });
		expect(configFile().presets.at(-1)).toEqual(replaced);

		expect(
			await expectJson(
				t.request("/api/presets"),
				200,
				PresetViewSchema.array(),
			),
		).toEqual([...t.config.presets, replaced]);

		const res = await t.request(`/api/presets/${created.id}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
		expect(configFile().presets).toEqual(t.config.presets);
	});

	it("keeps prefetchUrls in the preset's settings and validates it", async () => {
		const withPrefetch = {
			...settings,
			prefetchUrls: { onError: "fail", maxUrls: 2 },
		};
		const created = await expectJson(
			t.json("POST", "/api/presets", {
				name: "Summarize",
				settings: withPrefetch,
			}),
			201,
			PresetViewSchema,
		);
		expect(created.settings).toEqual(withPrefetch);
		expect(configFile().presets.at(-1)?.settings).toEqual(withPrefetch);
		for (const prefetchUrls of [
			{ maxUrls: 2 },
			{ onError: "fail", maxUrls: 0 },
		]) {
			await expectError(
				t.json("PATCH", `/api/presets/${created.id}`, {
					settings: { ...settings, prefetchUrls },
				}),
				400,
				"validation_error",
			);
		}
		expect(configFile().presets.at(-1)?.settings).toEqual(withPrefetch);
	});

	it("allows deleting a preset that is still referenced", async () => {
		const res = await t.request("/api/presets/preset-1", { method: "DELETE" });
		expect(res.status).toBe(204);
		expect(configFile()).toMatchObject({
			presets: [],
			defaultPresetId: "preset-1",
		});
	});

	it("reports unknown presets and invalid bodies", async () => {
		await expectError(
			t.json("PATCH", "/api/presets/missing", { name: "x" }),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/presets/missing", { method: "DELETE" }),
			404,
			"not_found",
		);
		await expectError(
			t.json("POST", "/api/presets", { name: "x" }),
			400,
			"validation_error",
		);
		await expectError(
			t.json("POST", "/api/presets", {
				name: "x",
				settings: { ...settings, presetId: "p" },
			}),
			400,
			"validation_error",
		);
		await expectError(
			t.json("PATCH", "/api/presets/preset-1", { id: "other" }),
			400,
			"validation_error",
		);
		expect(configFile().presets).toEqual(t.config.presets);
	});
});
