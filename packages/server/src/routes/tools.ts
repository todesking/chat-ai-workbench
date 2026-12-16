import { ToolInfoSchema } from "@caw/core";
import { createRoute } from "@hono/zod-openapi";
import { type AppDeps, createRouter, errorResponses } from "../router.ts";

const listRoute = createRoute({
	method: "get",
	path: "/tools",
	tags: ["tools"],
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

export function toolRoutes(deps: AppDeps) {
	const { runner } = deps;
	return createRouter().openapi(listRoute, (c) =>
		c.json(
			runner.tools.list().map((tool) => ({
				name: tool.name,
				description: tool.description,
				optionsSchema: runner.tools.optionsJsonSchema(tool),
			})),
			200,
		),
	);
}
