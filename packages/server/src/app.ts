import { consoleLogger } from "@caw/core";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type MiddlewareHandler } from "hono";
import { chatgptCallback } from "./chatgpt-callback.ts";
import { ApiError, errorResponse, toApiError } from "./errors.ts";
import { protection } from "./protection.ts";
import { type AppDeps, createRouter } from "./router.ts";
import { blobRoutes } from "./routes/blobs.ts";
import { CHATGPT_CALLBACK_PATH, chatgptRoutes } from "./routes/chatgpt.ts";
import { configRoutes } from "./routes/config.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { eventRoutes } from "./routes/events.ts";
import { generationRoutes } from "./routes/generations.ts";
import { presetRoutes } from "./routes/presets.ts";
import { projectRoutes } from "./routes/projects.ts";
import { providerRoutes } from "./routes/providers.ts";
import { searchRoutes } from "./routes/search.ts";
import { toolRoutes } from "./routes/tools.ts";

export type { AppDeps } from "./router.ts";

export const API_VERSION = "0.0.0";

export function createApiApp(deps: AppDeps) {
	return createRouter()
		.basePath("/api")
		.route("/", conversationRoutes(deps))
		.route("/", projectRoutes(deps))
		.route("/", generationRoutes(deps))
		.route("/", providerRoutes(deps))
		.route("/", chatgptRoutes(deps))
		.route("/", presetRoutes(deps))
		.route("/", configRoutes(deps))
		.route("/", blobRoutes(deps))
		.route("/", toolRoutes(deps))
		.route("/", searchRoutes(deps))
		.route("/", eventRoutes(deps))
		.doc("/openapi.json", {
			openapi: "3.0.0",
			info: { title: "Chat AI Workbench API", version: API_VERSION },
		})
		.get("/health", (c) => c.json({ status: "ok" as const }));
}

export type AppType = ReturnType<typeof createApiApp>;

export type CreateAppOptions = AppDeps & {
	// Directory of the built web app; served with an index.html fallback.
	webRoot?: string;
};

function isApiPath(path: string): boolean {
	return path === "/api" || path.startsWith("/api/");
}

function skipApi(handler: MiddlewareHandler): MiddlewareHandler {
	return (c, next) => (isApiPath(c.req.path) ? next() : handler(c, next));
}

export function createApp(options: CreateAppOptions) {
	const logger = options.logger ?? consoleLogger;
	const { port } = options;
	const app = new Hono();
	app.onError((error, c) => errorResponse(c, toApiError(error, logger)));
	app.notFound((c) =>
		errorResponse(
			c,
			new ApiError(404, "not_found", `${c.req.method} ${c.req.path} not found`),
		),
	);
	app.use(
		protection({
			port: typeof port === "number" ? () => port : port,
		}),
	);
	app.route("/", createApiApp(options));
	// Registered before the web app's index.html fallback.
	app.get(CHATGPT_CALLBACK_PATH, chatgptCallback(options.chatgptAuth, logger));
	if (options.webRoot !== undefined) {
		const root = options.webRoot;
		app.get(
			"*",
			skipApi(serveStatic({ root })),
			skipApi(serveStatic({ root, path: "index.html" })),
		);
	}
	return app;
}
