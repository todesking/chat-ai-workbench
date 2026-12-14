import type {
	AppEventBus,
	ChatGptAuth,
	ConfigStore,
	Db,
	FetchFunction,
	GenerationRunner,
	Logger,
	Providers,
} from "@caw/core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { errorResponse, validationError } from "./errors.ts";
import { ErrorSchema } from "./schemas.ts";

export type ConfigSource = Pick<
	ConfigStore,
	| "paths"
	| "getConfig"
	| "getLoadError"
	| "reload"
	| "addPreset"
	| "updatePreset"
	| "deletePreset"
	| "updateAppSettings"
>;

export type ProvidersApi = Pick<
	Providers,
	| "get"
	| "put"
	| "delete"
	| "listModels"
	| "hasSecret"
	| "setSecret"
	| "deleteSecret"
>;

export type ChatGptAuthApi = Pick<
	ChatGptAuth,
	"startLogin" | "handleCallback" | "logout" | "status"
>;

export type AppDeps = {
	db: Db;
	config: ConfigSource;
	// Providers with their credentials; changes to providers go through it.
	providers: ProvidersApi;
	runner: GenerationRunner;
	// Sign in with ChatGPT for chatgpt providers.
	chatgptAuth: ChatGptAuthApi;
	// Where changes are reported; GET /api/events passes them on. The config,
	// providers, runner and chatgptAuth report theirs to the same bus.
	events: Pick<AppEventBus, "publish" | "subscribe">;
	// The listening port, used to validate Host and Origin and to build the
	// ChatGPT sign-in's redirect URI.
	port: number | (() => number);
	// Writes a database backup and returns its path.
	backup: () => string;
	// Used for model list requests (defaults to the global fetch).
	fetch?: FetchFunction;
	logger?: Logger;
};

export function createRouter() {
	return new OpenAPIHono({
		defaultHook: (result, c) => {
			if (!result.success) {
				return errorResponse(c, validationError(result.error, result.target));
			}
		},
	});
}

function errorResponseSpec(description: string) {
	return {
		description,
		content: { "application/json": { schema: ErrorSchema } },
	};
}

export const errorResponses = {
	400: errorResponseSpec("Invalid request"),
	403: errorResponseSpec("Rejected Host or Origin"),
	404: errorResponseSpec("Not found"),
} as const;

export const conflictResponse = {
	409: errorResponseSpec("The request conflicts with the current state"),
} as const;

export const shuttingDownResponse = {
	503: errorResponseSpec("The server is shutting down"),
} as const;
