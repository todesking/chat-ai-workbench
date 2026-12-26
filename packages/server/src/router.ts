import type {
	AppEventBus,
	ChatGptAuth,
	ConfigStore,
	Conversations,
	Db,
	FetchFunction,
	GenerationRunner,
	Logger,
	Projects,
	Providers,
} from "@caw/core";
import { type ApiErrorCode, apiErrorBodySchema } from "@caw/shared";
import { OpenAPIHono, type z } from "@hono/zod-openapi";
import type { ValidationTargets } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
	ApiError,
	type ErrorBody,
	errorResponse,
	validationError,
} from "./errors.ts";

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
	| "setToolOptions"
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
	// Changes to conversations and projects go through these.
	conversations: Conversations;
	projects: Projects;
	// Sign in with ChatGPT for chatgpt providers.
	chatgptAuth: ChatGptAuthApi;
	// The changes that GET /api/events passes on. The config, providers, runner,
	// conversations, projects and chatgptAuth report theirs to this bus.
	events: Pick<AppEventBus, "subscribe">;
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
	413: "The request body is too large",
	415: "The request body is not of a supported media type",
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

const ERROR_STATUSES = [
	400, 403, 404, 409, 413, 415, 500, 502, 503,
] as const satisfies readonly ErrorStatus[];

type KeysOfEach<T> = T extends unknown ? keyof T : never;

// Only the declared statuses are keys: optional ones would make
// @hono/zod-openapi accept any response body.
type ErrorResponses<T extends RouteErrors> = Record<
	(keyof typeof COMMON_ERRORS | KeysOfEach<T>) & ErrorStatus,
	ErrorResponseSpec
>;

// The error responses of a route: for each status, the codes it may come
// with (listed in the OpenAPI document as an enum), with COMMON_ERRORS added.
export function errorResponses<T extends RouteErrors[]>(
	...routeErrors: T
): ErrorResponses<T[number]> {
	const responses: Partial<Record<ErrorStatus, ErrorResponseSpec>> = {};
	for (const status of ERROR_STATUSES) {
		const codes = new Set(
			[COMMON_ERRORS, ...routeErrors].flatMap(
				(errors: RouteErrors) => errors[status] ?? [],
			),
		);
		if (codes.size === 0) continue;
		responses[status] = jsonResponse(
			ERROR_DESCRIPTIONS[status],
			apiErrorBodySchema([...codes]),
		);
	}
	// The loop fills exactly the statuses of COMMON_ERRORS and routeErrors,
	// which TypeScript cannot follow.
	return responses as ErrorResponses<T[number]>;
}

export function jsonResponse<T extends z.ZodType>(
	description: string,
	schema: T,
) {
	return { description, content: { "application/json": { schema } } };
}

export function jsonBody<T extends z.ZodType>(schema: T) {
	return {
		content: { "application/json": { schema } },
		required: true,
	};
}

// Refuses larger requests before they are read.
export function limitBody(maxSize: number, code: ApiErrorCode) {
	return bodyLimit({
		maxSize,
		onError: () => {
			throw new ApiError(413, code, `The request exceeds ${maxSize} bytes`);
		},
	});
}

type ValidationResult = { target: keyof ValidationTargets } & (
	| { success: true }
	| { success: false; error: z.ZodError }
);

// The hook of routes whose form is a single `file` field.
export function fileUploadHook(result: ValidationResult): undefined {
	if (result.success) return;
	if (result.target === "form") {
		throw new ApiError(
			400,
			"bad_request",
			"The request needs one `file` field holding a file",
		);
	}
	throw validationError(result.error, result.target);
}
