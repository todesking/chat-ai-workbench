import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createToolRegistry } from "./registry.ts";
import { testToolContext } from "./test-helpers.ts";
import { defineTool, type HostedTool } from "./types.ts";

const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({
		text: z.string().describe("The text to echo"),
		times: z.number().int().positive().optional(),
	}),
	optionsSchema: z.strictObject({
		prefix: z.string().optional().meta({ description: "Put before the text" }),
		limit: z.number().int().positive().default(3),
	}),
	async execute(input, options) {
		return {
			output: `${options.prefix ?? ""}${input.text.repeat(input.times ?? 1)}`,
		};
	},
});

const failingTool = defineTool({
	name: "fail",
	description: "Always fails.",
	inputSchema: z.strictObject({}),
	optionsSchema: z.strictObject({}),
	async execute() {
		throw new Error("boom");
	},
});

const registry = createToolRegistry([echoTool, failingTool]);

const hostedTool: HostedTool = {
	kind: "hosted",
	name: "hosted",
	description: "Run by the provider.",
	optionsSchema: z.strictObject({ size: z.string().default("low") }),
};

describe("createToolRegistry", () => {
	it("looks tools up by name", () => {
		expect(registry.get("echo")).toBe(echoTool);
		expect(registry.get("missing")).toBeUndefined();
		expect(registry.list().map((tool) => tool.name)).toEqual(["echo", "fail"]);
	});

	it("rejects duplicate names", () => {
		expect(() => createToolRegistry([echoTool, echoTool])).toThrow(
			"Duplicate tool name: echo",
		);
	});
});

describe("resolveOptions", () => {
	it("fills in the schema's defaults for the enabled tools", () => {
		expect(registry.resolveOptions(undefined, undefined)).toEqual({
			ok: true,
			options: {},
		});
		expect(
			registry.resolveOptions({ echo: { prefix: "> " }, fail: {} }, undefined),
		).toEqual({
			ok: true,
			options: { echo: { prefix: "> ", limit: 3 }, fail: {} },
		});
	});

	it("applies the settings to the defaults of config.json as a merge patch", () => {
		const configs = {
			echo: { options: { prefix: "> ", limit: 5 } },
			fail: { apiKey: { env: "KEY" } },
		};
		expect(registry.resolveOptions({ echo: {} }, configs)).toEqual({
			ok: true,
			options: { echo: { prefix: "> ", limit: 5 } },
		});
		expect(
			registry.resolveOptions(
				{ echo: { prefix: null, limit: 7 }, fail: {} },
				configs,
			),
		).toEqual({ ok: true, options: { echo: { limit: 7 }, fail: {} } });
		// Defaults of tools that are not enabled are not used.
		expect(registry.resolveOptions({ fail: {} }, configs)).toEqual({
			ok: true,
			options: { fail: {} },
		});
	});

	it("reports unknown tools and invalid options with paths", () => {
		expect(
			registry.resolveOptions(
				{ nope: {}, echo: { limit: 0, extra: true } },
				undefined,
			),
		).toEqual({
			ok: false,
			issues: [
				{ path: ["tools", "nope"], message: "Unknown tool: nope" },
				{ path: ["tools", "echo", "limit"], message: expect.any(String) },
				{
					path: ["tools", "echo"],
					message: expect.stringContaining("extra"),
				},
			],
		});
	});

	it("reports invalid defaults in config.json as such", () => {
		expect(
			registry.resolveOptions(
				{ echo: { limit: 2 } },
				{ echo: { options: { limit: -1 } } },
			),
		).toEqual({
			ok: false,
			issues: [
				{
					path: ["tools", "echo", "limit"],
					message: expect.stringMatching(
						/^Invalid default in config\.json \(tools\.echo\.options\): /,
					),
				},
			],
		});
	});

	it("reports results made invalid by the merge", () => {
		expect(
			registry.resolveOptions(
				{ echo: { prefix: 1 } },
				{ echo: { options: { prefix: "> " } } },
			),
		).toEqual({
			ok: false,
			issues: [
				{ path: ["tools", "echo", "prefix"], message: expect.any(String) },
			],
		});
	});
});

describe("validateOptions", () => {
	it("checks options against the tool's schema with relative paths", () => {
		expect(registry.validateOptions(echoTool, {})).toEqual([]);
		expect(registry.validateOptions(echoTool, { limit: 0 })).toEqual([
			{ path: ["limit"], message: expect.any(String) },
		]);
	});
});

describe("llmTools", () => {
	it("builds definitions for the enabled tools with a JSON Schema", () => {
		expect(registry.llmTools(undefined)).toEqual([]);
		expect(registry.llmTools({ echo: {}, unknown: {} })).toEqual([
			{
				name: "echo",
				description: "Echoes the text.",
				inputSchema: {
					type: "object",
					properties: {
						text: { type: "string", description: "The text to echo" },
						times: {
							type: "integer",
							exclusiveMinimum: 0,
							maximum: expect.any(Number),
						},
					},
					required: ["text"],
					additionalProperties: false,
				},
			},
		]);
	});
});

describe("optionsJsonSchema", () => {
	it("gives the JSON Schema of the options as accepted in the settings", () => {
		const tool = registry.get("echo");
		if (tool === undefined) throw new Error("missing");
		const schema = registry.optionsJsonSchema(tool);
		expect(schema).toEqual({
			type: "object",
			properties: {
				prefix: { type: "string", description: "Put before the text" },
				limit: {
					type: "integer",
					default: 3,
					exclusiveMinimum: 0,
					maximum: expect.any(Number),
				},
			},
			additionalProperties: false,
		});
		expect(registry.optionsJsonSchema(tool)).toBe(schema);
	});
});

describe("execute", () => {
	const ctx = testToolContext();

	it("runs the tool with the validated input and options", async () => {
		await expect(
			registry.execute(
				{ toolName: "echo", input: { text: "ab", times: 2 } },
				{ echo: { prefix: "> " } },
				ctx,
			),
		).resolves.toEqual({ output: "> abab" });
	});

	it("returns an error result for an input that does not match the schema", async () => {
		const result = await registry.execute(
			{ toolName: "echo", input: { text: 1 } },
			{ echo: {} },
			ctx,
		);
		expect(result).toEqual({
			isError: true,
			output: {
				error: "invalid_input",
				message: expect.stringContaining("text:"),
				issues: [{ path: ["text"], message: expect.any(String) }],
			},
		});
	});

	it("returns an error result for an unknown or disabled tool", async () => {
		for (const toolName of ["nope", "fail"]) {
			const result = await registry.execute(
				{ toolName, input: {} },
				{ echo: {} },
				ctx,
			);
			expect(result).toEqual({
				isError: true,
				output: {
					error: "unknown_tool",
					message: `Unknown tool: ${toolName}. Available tools: echo`,
				},
			});
		}
	});

	it("returns an error result for invalid options", async () => {
		const result = await registry.execute(
			{ toolName: "echo", input: { text: "a" } },
			{ echo: { limit: -1 } },
			ctx,
		);
		expect(result).toMatchObject({
			isError: true,
			output: { error: "invalid_options" },
		});
	});

	it("converts an exception thrown by the tool into an error result", async () => {
		await expect(
			registry.execute({ toolName: "fail", input: {} }, { fail: {} }, ctx),
		).resolves.toEqual({
			isError: true,
			output: { error: "tool_failed", message: "boom" },
		});
	});

	it("gives each tool a cache namespaced by its name", async () => {
		const counter = (name: string) =>
			defineTool({
				name,
				description: "Counts its calls.",
				inputSchema: z.strictObject({}),
				optionsSchema: z.strictObject({}),
				async execute(_input, _options, toolCtx) {
					const previous = toolCtx.cache.get("count");
					const count = (typeof previous === "number" ? previous : 0) + 1;
					toolCtx.cache.set("count", count);
					return { output: count };
				},
			});
		const tools = createToolRegistry([counter("a"), counter("b")]);
		const cacheCtx = testToolContext();
		const call = (toolName: string) =>
			tools.execute({ toolName, input: {} }, { a: {}, b: {} }, cacheCtx);

		await expect(call("a")).resolves.toEqual({ output: 1 });
		await expect(call("a")).resolves.toEqual({ output: 2 });
		await expect(call("b")).resolves.toEqual({ output: 1 });
		expect(cacheCtx.caches.get("a")?.get("count")).toBe(2);
		expect(cacheCtx.caches.get("b")?.get("count")).toBe(1);
	});

	it("gives each tool the API key of its name", async () => {
		const keyed = (name: string) =>
			defineTool({
				name,
				description: "Reports its key.",
				inputSchema: z.strictObject({}),
				optionsSchema: z.strictObject({}),
				async execute(_input, _options, toolCtx) {
					const key = await toolCtx.apiKey();
					toolCtx.invalidateApiKey();
					return { output: key ?? null };
				},
			});
		const tools = createToolRegistry([keyed("a"), keyed("b")]);
		const keyCtx = testToolContext({
			apiKey: async (tool) => (tool === "a" ? "key-a" : undefined),
		});
		const call = (toolName: string) =>
			tools.execute({ toolName, input: {} }, { a: {}, b: {} }, keyCtx);

		await expect(call("a")).resolves.toEqual({ output: "key-a" });
		await expect(call("b")).resolves.toEqual({ output: null });
		expect(keyCtx.invalidatedApiKeys).toEqual(["a", "b"]);
	});

	it("rethrows when the call was aborted", async () => {
		const controller = new AbortController();
		const abortError = new DOMException("Aborted", "AbortError");
		const tool = defineTool({
			name: "wait",
			description: "Waits until aborted.",
			inputSchema: z.strictObject({}),
			optionsSchema: z.strictObject({}),
			execute: (_input, _options, toolCtx) =>
				new Promise((_resolve, reject) => {
					toolCtx.signal.addEventListener("abort", () => reject(abortError));
				}),
		});
		const promise = createToolRegistry([tool]).execute(
			{ toolName: "wait", input: {} },
			{ wait: {} },
			testToolContext({ signal: controller.signal }),
		);
		controller.abort();
		await expect(promise).rejects.toBe(abortError);
	});
});

describe("hosted tools", () => {
	const tools = createToolRegistry([echoTool, hostedTool]);

	it("are given to the LLM with their resolved options", () => {
		const resolved = tools.resolveOptions({ hosted: {} }, undefined);
		if (!resolved.ok) throw new Error("invalid options");
		expect(tools.llmTools(resolved.options)).toEqual([
			{
				name: "hosted",
				description: "Run by the provider.",
				inputSchema: { type: "object", properties: {} },
				hosted: { options: { size: "low" } },
			},
		]);
	});

	it("are unknown when called as a function", async () => {
		const result = await tools.execute(
			{ toolName: "hosted", input: {} },
			{ echo: {}, hosted: {} },
			testToolContext(),
		);
		expect(result).toEqual({
			isError: true,
			output: {
				error: "unknown_tool",
				message: "Unknown tool: hosted. Available tools: echo",
			},
		});
	});
});
