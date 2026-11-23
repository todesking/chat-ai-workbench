import type {
	Db,
	GenerationConfigSource,
	GenerationRunner,
	Logger,
} from "@caw/core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { errorResponse, validationError } from "./errors.ts";
import { ErrorSchema } from "./schemas.ts";

export type AppDeps = {
	db: Db;
	config: GenerationConfigSource;
	runner: GenerationRunner;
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
