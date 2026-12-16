import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createToolRegistry } from "./registry.ts";
import { testToolContext } from "./test-helpers.ts";
import { defineTool } from "./types.ts";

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

describe("validateSettings", () => {
	it("accepts known tools with valid options", () => {
		expect(registry.validateSettings(undefined)).toEqual([]);
		expect(
			registry.validateSettings({ echo: { prefix: "> " }, fail: {} }),
		).toEqual([]);
	});

	it("reports unknown tools and invalid options with paths", () => {
		expect(
			registry.validateSettings({
				nope: {},
				echo: { limit: 0, extra: true },
			}),
		).toEqual([
			{ path: ["tools", "nope"], message: "Unknown tool: nope" },
			{ path: ["tools", "echo", "limit"], message: expect.any(String) },
			{ path: ["tools", "echo"], message: expect.stringContaining("extra") },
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
