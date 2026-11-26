import { describe, expect, it } from "vitest";
import { defaultToolRegistry } from "./builtin.ts";

describe("defaultToolRegistry", () => {
	it("provides web_fetch with its LLM definition", () => {
		expect(defaultToolRegistry.list().map((tool) => tool.name)).toEqual([
			"web_fetch",
		]);
		expect(defaultToolRegistry.llmTools({ web_fetch: {} })).toEqual([
			{
				name: "web_fetch",
				description: expect.stringContaining("Fetch a web page"),
				inputSchema: {
					type: "object",
					properties: {
						url: { type: "string", description: expect.any(String) },
					},
					required: ["url"],
					additionalProperties: false,
				},
			},
		]);
	});

	it("validates the web_fetch options", () => {
		expect(
			defaultToolRegistry.validateSettings({ web_fetch: { maxChars: 1000 } }),
		).toEqual([]);
		expect(
			defaultToolRegistry.validateSettings({
				web_fetch: { maxChars: 1.5 },
			}),
		).toEqual([
			{ path: ["tools", "web_fetch", "maxChars"], message: expect.any(String) },
		]);
		expect(
			defaultToolRegistry.validateSettings({ web_fetch: { maxChars: 0 } }),
		).toHaveLength(1);
	});
});
