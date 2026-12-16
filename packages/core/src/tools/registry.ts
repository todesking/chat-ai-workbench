import * as z from "zod";
import { errorMessage } from "../error-message.ts";
import type { LlmTool } from "../llm/types.ts";
import {
	type JsonObject,
	JsonObjectSchema,
	type JsonValue,
} from "../shared/json-value.ts";
import {
	formatIssues,
	type SettingsIssue,
	zodIssues,
} from "../shared/settings.ts";
import {
	type Tool,
	type ToolExecutionContext,
	type ToolResult,
	toolContextFor,
} from "./types.ts";

export type ToolSettings = Record<string, JsonObject>;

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
	// Checks the `tools` generation setting: unknown tool names and options
	// that do not match the tool's schema. Paths start with "tools".
	validateSettings(tools: ToolSettings | undefined): SettingsIssue[];
	// The definitions passed to the LLM for the enabled tools.
	llmTools(tools: ToolSettings | undefined): LlmTool[];
	// Runs one tool call against the enabled tools. Invalid calls and failures
	// become error results; only an abort of `ctx.signal` is rethrown.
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

function jsonSchemaOf(type: z.ZodType): JsonObject {
	const { $schema: _, ...schema } = z.toJSONSchema(type, { io: "input" });
	return JsonObjectSchema.parse(schema);
}

export function inputJsonSchema(tool: Tool): JsonObject {
	return jsonSchemaOf(tool.inputSchema);
}

export function optionsJsonSchema(tool: Tool): JsonObject {
	return jsonSchemaOf(tool.optionsSchema);
}

function cachedPerTool(
	build: (tool: Tool) => JsonObject,
): (tool: Tool) => JsonObject {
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

		validateSettings(settings) {
			const issues: SettingsIssue[] = [];
			for (const [name, options] of Object.entries(settings ?? {})) {
				const tool = byName.get(name);
				if (tool === undefined) {
					issues.push({
						path: ["tools", name],
						message: `Unknown tool: ${name}`,
					});
					continue;
				}
				const result = tool.optionsSchema.safeParse(options);
				if (!result.success) {
					for (const issue of zodIssues(result.error)) {
						issues.push({ ...issue, path: ["tools", name, ...issue.path] });
					}
				}
			}
			return issues;
		},

		llmTools(settings) {
			return Object.keys(settings ?? {}).flatMap((name) => {
				const tool = byName.get(name);
				if (tool === undefined) return [];
				return [
					{
						name: tool.name,
						description: tool.description,
						inputSchema: schemaOf(tool),
					},
				];
			});
		},

		async execute(call, settings, ctx) {
			const tool = byName.get(call.toolName);
			const options = settings?.[call.toolName];
			if (tool === undefined || options === undefined) {
				const available = Object.keys(settings ?? {}).filter((name) =>
					byName.has(name),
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
