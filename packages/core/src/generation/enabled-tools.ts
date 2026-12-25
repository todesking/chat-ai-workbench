import {
	formatIssues,
	type GenerationErrorInfo,
	type GenerationSettings,
	type JsonObject,
	type ProjectContext,
	type SettingsIssue,
	type ToolOptions,
} from "@caw/shared";
import { providerIn } from "../config/provider-in.ts";
import { hasHostedTool, hostedToolProviderTypes } from "../llm/providers.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ExecutionEnvironment } from "./types.ts";

// The tools a generation passes to the model and runs.
export type EnabledTools = {
	registry: ToolRegistry;
	options: Record<string, JsonObject>;
	projectContext: ProjectContext | null;
};

export type EnabledToolsResolution =
	| {
			ok: true;
			// The options of the tools in the settings, without the project
			// document tools.
			toolOptions: ToolOptions;
			enabled: EnabledTools;
	  }
	| { ok: false; error: GenerationErrorInfo };

// Reads config.json, so it is called once per generation: changes to it do
// not affect a running generation.
export function resolveEnabledTools(
	env: ExecutionEnvironment,
	provider: string,
	tools: GenerationSettings["tools"],
	projectContext: ProjectContext | null,
): EnabledToolsResolution {
	const resolution = env.tools.resolveOptions(
		tools,
		env.config.getConfig().tools,
	);
	const issues = [
		...(resolution.ok ? [] : resolution.issues),
		...unsupportedTools(env, provider, tools),
	];
	if (!resolution.ok || issues.length > 0) {
		return { ok: false, error: invalidSettings(issues) };
	}
	const projectTools = projectContext?.tools ?? [];
	return {
		ok: true,
		toolOptions: resolution.options,
		enabled: {
			registry:
				projectTools.length === 0 ? env.tools : env.toolsWithProjectDocuments,
			options: {
				...resolution.options,
				...Object.fromEntries(projectTools.map((name) => [name, {}])),
			},
			projectContext,
		},
	};
}

// The enabled hosted tools that the provider does not have. Leaving them out
// silently would make a reply without a search look like one with it.
function unsupportedTools(
	env: ExecutionEnvironment,
	provider: string,
	tools: GenerationSettings["tools"],
): SettingsIssue[] {
	const type = providerIn(env.config.getConfig(), provider)?.type;
	// A provider that is gone fails when it is resolved.
	if (type === undefined) return [];
	return Object.keys(tools ?? {})
		.filter(
			(name) =>
				env.tools.get(name)?.kind === "hosted" && !hasHostedTool(type, name),
		)
		.map((name) => ({
			path: ["tools", name],
			message: `${name} is run by the provider, and only providers of these types have it: ${hostedToolProviderTypes(name).join(", ")} (this one is ${type})`,
		}));
}

function invalidSettings(issues: SettingsIssue[]): GenerationErrorInfo {
	return {
		code: "invalid_settings",
		message: `Invalid generation settings: ${formatIssues(issues)}`,
		details: {
			issues: issues.map((issue) => ({
				path: issue.path,
				message: issue.message,
			})),
		},
	};
}
