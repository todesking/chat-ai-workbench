import { hostedToolProviderTypes, type Tool } from "@caw/core";
import {
	type Config,
	formatIssues,
	type JsonObject,
	SettingsError,
	ToolInfoSchema,
	ToolOptionsBodySchema,
} from "@caw/shared";
import { createRoute } from "@hono/zod-openapi";
import { notFound } from "../errors.ts";
import { NameParamSchema } from "../params.ts";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
} from "../router.ts";

const tags = ["tools"];

const listRoute = createRoute({
	method: "get",
	path: "/tools",
	tags,
	summary: "List the tools generations can enable",
	description:
		"Enable a tool with the `tools` generation setting, keyed by the tool's name.",
	responses: {
		200: {
			description: "The available tools",
			content: { "application/json": { schema: ToolInfoSchema.array() } },
		},
		...errorResponses(),
	},
});

const putOptionsRoute = createRoute({
	method: "put",
	path: "/tools/{name}/options",
	tags,
	summary: "Replace the default options of a tool",
	description:
		"Writes `tools.<name>.options` in config.json. Invalid options are rejected with `invalid_settings`, whose issue paths are relative to the body.",
	request: {
		params: NameParamSchema,
		body: {
			content: { "application/json": { schema: ToolOptionsBodySchema } },
			required: true,
		},
	},
	responses: {
		200: {
			description: "The tool with its new defaults",
			content: { "application/json": { schema: ToolInfoSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			400: ["invalid_settings"],
			404: ["not_found"],
			409: ["config_invalid"],
		}),
	},
});

function toolDefaults(config: Config, name: string): JsonObject {
	const tools = config.tools ?? {};
	return Object.hasOwn(tools, name) ? (tools[name]?.options ?? {}) : {};
}

export function toolRoutes(deps: AppDeps) {
	const { config, runner } = deps;
	const toolInfo = (tool: Tool, current: Config) => ({
		name: tool.name,
		description: tool.description,
		optionsSchema: runner.tools.optionsJsonSchema(tool),
		defaults: toolDefaults(current, tool.name),
		...(tool.kind === "hosted"
			? { providerTypes: hostedToolProviderTypes(tool.name) }
			: {}),
	});
	return createRouter()
		.openapi(listRoute, (c) => {
			const current = config.getConfig();
			return c.json(
				runner.tools.list().map((tool) => toolInfo(tool, current)),
				200,
			);
		})
		.openapi(putOptionsRoute, (c) => {
			const { name } = c.req.valid("param");
			const tool = runner.tools.get(name);
			if (tool === undefined) throw notFound(`tool ${name} not found`);
			const options = c.req.valid("json");
			const issues = runner.tools.validateOptions(tool, options);
			if (issues.length > 0) {
				throw new SettingsError(
					"invalid_settings",
					`Invalid options of tool ${name}: ${formatIssues(issues)}`,
					issues,
				);
			}
			config.setToolOptions(
				name,
				Object.keys(options).length === 0 ? null : options,
			);
			return c.json(toolInfo(tool, config.getConfig()), 200);
		});
}
