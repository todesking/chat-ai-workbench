import * as z from "zod";
import type { LlmTool } from "../llm/types.ts";
import {
	type JsonObject,
	JsonObjectSchema,
	type JsonValue,
	type SettingsIssue,
} from "../settings.ts";
import {
	type Tool,
	type ToolExecutionContext,
	type ToolResult,
	toolCacheFor,
	zodIssues,
} from "./types.ts";

export type ToolSettings = Record<string, JsonObject>;

export type ToolCallRequest = {
	toolName: string;
	input: JsonValue;
};

export type ToolRegistry = {
	get(name: string): Tool | undefined;
	list(): Tool[];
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

function formatIssues(issues: SettingsIssue[]): string {
	return issues
		.map((issue) =>
			issue.path.length === 0
				? issue.message
				: `${issue.path.join(".")}: ${issue.message}`,
		)
		.join("; ");
}

export function inputJsonSchema(tool: Tool): JsonObject {
	const { $schema: _, ...schema } = z.toJSONSchema(tool.inputSchema, {
		io: "input",
	});
	return JsonObjectSchema.parse(schema);
}

export function createToolRegistry(tools: readonly Tool[]): ToolRegistry {
	const byName = new Map<string, Tool>();
	for (const tool of tools) {
		if (byName.has(tool.name)) {
			throw new Error(`Duplicate tool name: ${tool.name}`);
		}
		byName.set(tool.name, tool);
	}
	const schemas = new Map<string, JsonObject>();
	const schemaOf = (tool: Tool): JsonObject => {
		let schema = schemas.get(tool.name);
		if (schema === undefined) {
			schema = inputJsonSchema(tool);
			schemas.set(tool.name, schema);
		}
		return schema;
	};

	return {
		get: (name) => byName.get(name),
		list: () => [...byName.values()],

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
				return await bound.run({
					...ctx,
					cache: toolCacheFor(ctx.cache, tool.name),
				});
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				return errorResult({
					error: "tool_failed",
					message: error instanceof Error ? error.message : String(error),
				});
			}
		},
	};
}
