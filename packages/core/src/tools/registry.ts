import {
	applyMergePatch,
	formatIssues,
	type JsonObject,
	JsonObjectSchema,
	type JsonValue,
	type SettingsIssue,
	type ToolConfig,
	zodIssues,
} from "@caw/shared";
import { errorMessage } from "../error-message.ts";
import { jsonSchemaOf } from "../json-schema.ts";
import type { LlmTool } from "../llm/types.ts";
import {
	type AppTool,
	type Tool,
	type ToolExecutionContext,
	type ToolResult,
	toolContextFor,
} from "./types.ts";

export type ToolSettings = Record<string, JsonObject>;

// The `tools` section of config.json.
export type ToolConfigs = Record<string, ToolConfig>;

export type ToolOptionsResolution =
	| { ok: true; options: ToolSettings }
	| { ok: false; issues: SettingsIssue[] };

export type ToolCallRequest = {
	toolName: string;
	input: JsonValue;
};

export type ToolRegistry = {
	get(name: string): Tool | undefined;
	list(): Tool[];
	// The JSON Schema of the options (as accepted in the settings) of one of
	// the registry's tools, built once per tool.
	optionsJsonSchema(tool: Tool): JsonObject;
	// Checks options against the tool's schema. Paths are relative to the
	// options.
	validateOptions(tool: Tool, options: JsonValue): SettingsIssue[];
	// The options each tool enabled by the `tools` generation setting runs
	// with: the tool's default options in config.json with the setting's value
	// applied as a JSON Merge Patch, parsed by the tool's schema (which fills
	// in its defaults). Unknown tools, invalid defaults in config.json and
	// invalid results are issues, with paths starting with "tools".
	resolveOptions(
		tools: ToolSettings | undefined,
		configs: ToolConfigs | undefined,
	): ToolOptionsResolution;
	// The definitions passed to the LLM for the enabled tools, whose options
	// are given as resolved by resolveOptions.
	llmTools(tools: ToolSettings | undefined): LlmTool[];
	// Runs one tool call against the enabled tools, whose options are given
	// as resolved by resolveOptions. Hosted tools are unknown here. Invalid
	// calls and failures become error results; only an abort of `ctx.signal` is
	// rethrown.
	execute(
		call: ToolCallRequest,
		tools: ToolSettings | undefined,
		ctx: ToolExecutionContext,
	): Promise<ToolResult>;
};

function errorResult(output: JsonObject): ToolResult {
	return { output, isError: true };
}

function issuesJson(issues: SettingsIssue[]): JsonValue {
	return issues.map((issue) => ({ path: issue.path, message: issue.message }));
}

export function inputJsonSchema(tool: AppTool): JsonObject {
	return jsonSchemaOf(tool.inputSchema);
}

export function optionsJsonSchema(tool: Tool): JsonObject {
	return jsonSchemaOf(tool.optionsSchema);
}

function parseOptions(
	tool: Tool,
	options: JsonValue,
): { ok: true; options: JsonObject } | { ok: false; issues: SettingsIssue[] } {
	const result = tool.optionsSchema.safeParse(options);
	if (!result.success) return { ok: false, issues: zodIssues(result.error) };
	const json = JsonObjectSchema.safeParse(result.data);
	if (!json.success) {
		return {
			ok: false,
			issues: [{ path: [], message: "The options are not a JSON object" }],
		};
	}
	return { ok: true, options: json.data };
}

function validateOptions(tool: Tool, options: JsonValue): SettingsIssue[] {
	const parsed = parseOptions(tool, options);
	return parsed.ok ? [] : parsed.issues;
}

function cachedPerTool<T extends Tool>(
	build: (tool: T) => JsonObject,
): (tool: T) => JsonObject {
	const cache = new Map<string, JsonObject>();
	return (tool) => {
		let value = cache.get(tool.name);
		if (value === undefined) {
			value = build(tool);
			cache.set(tool.name, value);
		}
		return value;
	};
}

export function createToolRegistry(tools: readonly Tool[]): ToolRegistry {
	const byName = new Map<string, Tool>();
	for (const tool of tools) {
		if (byName.has(tool.name)) {
			throw new Error(`Duplicate tool name: ${tool.name}`);
		}
		byName.set(tool.name, tool);
	}
	const schemaOf = cachedPerTool(inputJsonSchema);
	const optionsSchemaOf = cachedPerTool(optionsJsonSchema);

	return {
		get: (name) => byName.get(name),
		list: () => [...byName.values()],
		optionsJsonSchema: optionsSchemaOf,

		validateOptions,

		resolveOptions(settings, configs) {
			const issues: SettingsIssue[] = [];
			const resolved: ToolSettings = {};
			for (const [name, override] of Object.entries(settings ?? {})) {
				const tool = byName.get(name);
				if (tool === undefined) {
					issues.push({
						path: ["tools", name],
						message: `Unknown tool: ${name}`,
					});
					continue;
				}
				const defaults =
					configs !== undefined && Object.hasOwn(configs, name)
						? (configs[name]?.options ?? {})
						: {};
				const defaultIssues = validateOptions(tool, defaults);
				if (defaultIssues.length > 0) {
					for (const issue of defaultIssues) {
						issues.push({
							path: ["tools", name, ...issue.path],
							message: `Invalid default in config.json (tools.${name}.options): ${issue.message}`,
						});
					}
					continue;
				}
				const parsed = parseOptions(tool, applyMergePatch(defaults, override));
				if (!parsed.ok) {
					for (const issue of parsed.issues) {
						issues.push({ ...issue, path: ["tools", name, ...issue.path] });
					}
					continue;
				}
				resolved[name] = parsed.options;
			}
			return issues.length > 0
				? { ok: false, issues }
				: { ok: true, options: resolved };
		},

		llmTools(settings) {
			return Object.entries(settings ?? {}).flatMap(([name, options]) => {
				const tool = byName.get(name);
				if (tool === undefined) return [];
				const { description } = tool;
				return tool.kind === "app"
					? [{ name, description, inputSchema: schemaOf(tool) }]
					: [
							{
								name,
								description,
								inputSchema: { type: "object", properties: {} },
								hosted: { options },
							},
						];
			});
		},

		async execute(call, settings, ctx) {
			const tool = byName.get(call.toolName);
			const options = settings?.[call.toolName];
			if (tool?.kind !== "app" || options === undefined) {
				const available = Object.keys(settings ?? {}).filter(
					(name) => byName.get(name)?.kind === "app",
				);
				return errorResult({
					error: "unknown_tool",
					message: `Unknown tool: ${call.toolName}. Available tools: ${
						available.length === 0 ? "(none)" : available.join(", ")
					}`,
				});
			}
			const bound = tool.bind(call.input, options);
			if (!bound.ok) {
				return errorResult({
					error: bound.target === "input" ? "invalid_input" : "invalid_options",
					message: `Invalid ${bound.target}: ${formatIssues(bound.issues)}`,
					issues: issuesJson(bound.issues),
				});
			}
			try {
				return await bound.run(toolContextFor(ctx, tool.name));
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				return errorResult({
					error: "tool_failed",
					message: errorMessage(error),
				});
			}
		},
	};
}
