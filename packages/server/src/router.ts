import type {
	ConfigStore,
	Db,
	FetchFunction,
	GenerationRunner,
	Logger,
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
	| "resolveApiKey"
	| "invalidateApiKey"
	| "putProvider"
	| "deleteProvider"
	| "addPreset"
	| "updatePreset"
	| "deletePreset"
	| "updateAppSettings"
	| "hasSecret"
	| "setSecret"
	| "deleteSecret"
>;

export type AppDeps = {
	db: Db;
	config: ConfigSource;
	runner: GenerationRunner;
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
