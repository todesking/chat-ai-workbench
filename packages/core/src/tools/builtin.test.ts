import type { JsonObject } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { defaultToolRegistry } from "./builtin.ts";

function settingsIssues(tools: Record<string, JsonObject>) {
	const resolved = defaultToolRegistry.resolveOptions(tools, undefined);
	return resolved.ok ? [] : resolved.issues;
}

describe("defaultToolRegistry", () => {
	it("provides web_fetch, kagi_search and web_search", () => {
		expect(defaultToolRegistry.list().map((tool) => tool.name)).toEqual([
			"web_fetch",
			"kagi_search",
			"web_search",
		]);
	});

	it("tells which tools give sources to cite", () => {
		expect(
			defaultToolRegistry
				.list()
				.flatMap((tool) =>
					tool.kind === "app" && tool.givesSources ? [tool.name] : [],
				),
		).toEqual(["web_fetch", "kagi_search"]);
	});

	it("provides web_fetch with its LLM definition", () => {
		expect(defaultToolRegistry.llmTools({ web_fetch: {} })).toEqual([
			{
				name: "web_fetch",
				description: expect.stringContaining("Fetch a web page"),
				inputSchema: {
					type: "object",
					properties: {
						url: { type: "string", description: expect.any(String) },
						offset: {
							type: "integer",
							default: 0,
							minimum: 0,
							maximum: Number.MAX_SAFE_INTEGER,
							description: expect.stringContaining("nextOffset"),
						},
					},
					required: ["url"],
					additionalProperties: false,
				},
			},
		]);
	});

	it("validates the web_fetch options", () => {
		expect(settingsIssues({ web_fetch: { maxChars: 1000 } })).toEqual([]);
		expect(
			settingsIssues({
				web_fetch: { maxChars: 1.5 },
			}),
		).toEqual([
			{ path: ["tools", "web_fetch", "maxChars"], message: expect.any(String) },
		]);
		expect(settingsIssues({ web_fetch: { maxChars: 0 } })).toHaveLength(1);
	});

	it("validates the web_search options", () => {
		const valid: JsonObject[] = [
			{},
			{
				searchContextSize: "high",
				externalWebAccess: false,
				allowedDomains: "example.com, example.org\nnodejs.org",
				blockedDomains: "",
				country: "JP",
				timezone: "Asia/Tokyo",
			},
			{ timezone: "UTC" },
		];
		for (const options of valid) {
			expect(settingsIssues({ web_search: options })).toEqual([]);
		}
		const invalid: JsonObject[] = [
			{ searchContextSize: "max" },
			{ allowedDomains: "example.com https://example.org" },
			{ blockedDomains: "http://example.com" },
			{ blockedDomains: "example.com/docs" },
			{ country: "JPN" },
			{ timezone: "Asia/Nowhere" },
			{ timezone: "+09:00" },
			{ city: "Tokyo" },
		];
		for (const options of invalid) {
			expect(
				settingsIssues({ web_search: options }),
				JSON.stringify(options),
			).toHaveLength(1);
		}
	});

	it("provides kagi_search with its LLM definition and options", () => {
		expect(defaultToolRegistry.llmTools({ kagi_search: {} })).toEqual([
			{
				name: "kagi_search",
				description: expect.stringContaining("web_fetch"),
				inputSchema: {
					type: "object",
					properties: {
						query: { type: "string", description: expect.any(String) },
						offset: {
							type: "integer",
							default: 0,
							minimum: 0,
							maximum: Number.MAX_SAFE_INTEGER,
							description: expect.stringContaining("nextOffset"),
						},
					},
					required: ["query"],
					additionalProperties: false,
				},
			},
		]);
		expect(
			settingsIssues({
				kagi_search: {
					limit: 50,
					region: "jp",
					safeSearch: true,
					lensId: "lens",
					cacheMaxAge: 0,
				},
			}),
		).toEqual([]);
		const invalid: JsonObject[] = [
			{ limit: 0 },
			{ limit: 51 },
			{ region: "jpn" },
			{ lensId: "" },
			{ cacheMaxAge: -1 },
			{ apiKey: { secret: "k" } },
		];
		for (const options of invalid) {
			expect(
				settingsIssues({ kagi_search: options }),
				JSON.stringify(options),
			).toHaveLength(1);
		}
	});
});
