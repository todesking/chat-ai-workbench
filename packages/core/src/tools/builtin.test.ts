import { describe, expect, it } from "vitest";
import type { JsonObject } from "../shared/json-value.ts";
import { defaultToolRegistry } from "./builtin.ts";

function settingsIssues(tools: Record<string, JsonObject>) {
	const resolved = defaultToolRegistry.resolveOptions(tools, undefined);
	return resolved.ok ? [] : resolved.issues;
}

describe("defaultToolRegistry", () => {
	it("provides web_fetch and kagi_search", () => {
		expect(defaultToolRegistry.list().map((tool) => tool.name)).toEqual([
			"web_fetch",
			"kagi_search",
		]);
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
