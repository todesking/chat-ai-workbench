import {
	AppSettingsPatchSchema,
	AppSettingsSchema,
	BackupResultSchema,
	ConfigStatusSchema,
} from "@caw/shared";
import { createRoute } from "@hono/zod-openapi";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
	jsonBody,
	jsonResponse,
} from "../router.ts";
import { appSettingsView } from "../views.ts";

const statusRoute = createRoute({
	method: "get",
	path: "/config/status",
	tags: ["config"],
	summary: "Whether config.json loaded successfully",
	responses: {
		200: jsonResponse(
			"The config path and the load error, if any",
			ConfigStatusSchema,
		),
		...errorResponses(),
	},
});

const getAppRoute = createRoute({
	method: "get",
	path: "/config/app",
	tags: ["config"],
	summary: "Get the app settings",
	responses: {
		200: jsonResponse("The app settings", AppSettingsSchema),
		...errorResponses(),
	},
});

const patchAppRoute = createRoute({
	method: "patch",
	path: "/config/app",
	tags: ["config"],
	summary: "Update the app settings",
	request: {
		body: jsonBody(AppSettingsPatchSchema),
	},
	responses: {
		200: jsonResponse("The updated app settings", AppSettingsSchema),
		...errorResponses(BODY_ERRORS, { 409: ["config_invalid"] }),
	},
});

const backupRoute = createRoute({
	method: "post",
	path: "/backup",
	tags: ["backup"],
	summary: "Back up the database",
	description: "Writes a copy of the database into the backups directory.",
	responses: {
		201: jsonResponse("The path of the backup file", BackupResultSchema),
		...errorResponses(),
	},
});

export function configRoutes(deps: AppDeps) {
	const { config, backup } = deps;
	return createRouter()
		.openapi(statusRoute, (c) => {
			// Picks up edits the file watcher may not have reported yet.
			config.reload();
			return c.json(
				{ configPath: config.paths.configPath, error: config.getLoadError() },
				200,
			);
		})
		.openapi(getAppRoute, (c) =>
			c.json(appSettingsView(config.getConfig()), 200),
		)
		.openapi(patchAppRoute, (c) => {
			config.updateAppSettings(c.req.valid("json"));
			return c.json(appSettingsView(config.getConfig()), 200);
		})
		.openapi(backupRoute, (c) => c.json({ path: backup() }, 201));
}
