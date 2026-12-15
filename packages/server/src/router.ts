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
import { type ApiErrorCode, JsonValueSchema } from "@caw/core";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { type ErrorBody, errorResponse, validationError } from "./errors.ts";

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

const ERROR_DESCRIPTIONS = {
	400: "Invalid request",
	403: "Rejected Host or Origin",
	404: "Not found",
	409: "The request conflicts with the current state",
	415: "The request body is not JSON",
	500: "Internal server error",
	502: "The provider failed",
	503: "The server is shutting down",
} as const;

type ErrorStatus = keyof typeof ERROR_DESCRIPTIONS;

// The codes a route returns besides those every route can return.
export type RouteErrors = Partial<Record<ErrorStatus, readonly ApiErrorCode[]>>;

// What any route can return: invalid parameters, a rejected Host or Origin
// and unexpected failures.
export const COMMON_ERRORS = {
	400: ["validation_error"],
	403: ["forbidden_host", "forbidden_origin"],
	500: ["internal_error"],
} as const satisfies RouteErrors;

// A route with a JSON body also fails on malformed JSON and other media
// types.
export const BODY_ERRORS = {
	400: ["bad_request"],
	415: ["unsupported_media_type"],
} as const satisfies RouteErrors;

type ErrorResponseSpec = {
	description: string;
	content: { "application/json": { schema: z.ZodType<ErrorBody> } };
};

function errorSchema(codes: readonly ApiErrorCode[]): z.ZodType<ErrorBody> {
	return z.object({
		error: z.object({
			code: z.enum(codes),
			message: z.string(),
			details: JsonValueSchema.optional(),
		}),
	});
}

const ERROR_STATUSES = [
	400, 403, 404, 409, 415, 500, 502, 503,
] as const satisfies readonly ErrorStatus[];

// The error responses of a route: for each status, the codes it may come
// with (listed in the OpenAPI document as an enum), with COMMON_ERRORS added.
export function errorResponses(
	...routeErrors: RouteErrors[]
): Partial<Record<ErrorStatus, ErrorResponseSpec>> {
	const responses: Partial<Record<ErrorStatus, ErrorResponseSpec>> = {};
	for (const status of ERROR_STATUSES) {
		const codes = new Set(
			[COMMON_ERRORS, ...routeErrors].flatMap(
				(errors: RouteErrors) => errors[status] ?? [],
			),
		);
		if (codes.size === 0) continue;
		responses[status] = {
			description: ERROR_DESCRIPTIONS[status],
			content: { "application/json": { schema: errorSchema([...codes]) } },
		};
	}
	return responses;
}
