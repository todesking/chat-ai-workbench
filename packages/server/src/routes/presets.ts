import {
	CreatePresetBodySchema,
	PresetViewSchema,
	UpdatePresetBodySchema,
} from "@caw/shared";
import { createRoute } from "@hono/zod-openapi";
import { notFound } from "../errors.ts";
import { IdParamSchema } from "../params.ts";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
	jsonBody,
	jsonResponse,
} from "../router.ts";

const tags = ["presets"];

const listRoute = createRoute({
	method: "get",
	path: "/presets",
	tags,
	summary: "List presets",
	responses: {
		200: jsonResponse("The presets in config order", PresetViewSchema.array()),
		...errorResponses(),
	},
});

const createPresetRoute = createRoute({
	method: "post",
	path: "/presets",
	tags,
	summary: "Create a preset",
	request: {
		body: jsonBody(CreatePresetBodySchema),
	},
	responses: {
		201: jsonResponse("The created preset", PresetViewSchema),
		...errorResponses(BODY_ERRORS, { 409: ["config_invalid"] }),
	},
});

const updateRoute = createRoute({
	method: "patch",
	path: "/presets/{id}",
	tags,
	summary: "Rename a preset or replace its settings",
	request: {
		params: IdParamSchema,
		body: jsonBody(UpdatePresetBodySchema),
	},
	responses: {
		200: jsonResponse("The updated preset", PresetViewSchema),
		...errorResponses(BODY_ERRORS, {
			404: ["not_found"],
			409: ["config_invalid"],
		}),
	},
});

const deleteRoute = createRoute({
	method: "delete",
	path: "/presets/{id}",
	tags,
	summary: "Delete a preset",
	description:
		"Settings that still refer to it (defaultPresetId, conversations, generations) are kept.",
	request: { params: IdParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses({ 404: ["not_found"], 409: ["config_invalid"] }),
	},
});

export function presetRoutes(deps: AppDeps) {
	const { config } = deps;
	return createRouter()
		.openapi(listRoute, (c) => c.json(config.getConfig().presets, 200))
		.openapi(createPresetRoute, (c) =>
			c.json(config.addPreset(c.req.valid("json")), 201),
		)
		.openapi(updateRoute, (c) => {
			const { id } = c.req.valid("param");
			return c.json(config.updatePreset(id, c.req.valid("json")), 200);
		})
		.openapi(deleteRoute, (c) => {
			const { id } = c.req.valid("param");
			if (!config.deletePreset(id)) throw notFound(`preset ${id} not found`);
			return c.body(null, 204);
		});
}
