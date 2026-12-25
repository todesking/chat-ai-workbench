import {
	ApiKeyError,
	type LlmError,
	type LlmErrorCode,
	type SecretsFileError,
} from "@caw/core";
import {
	type JsonValue,
	type ModelInfo,
	ModelListSchema,
	ProviderBodySchema,
	ProviderSchema,
	SecretBodySchema,
} from "@caw/shared";
import { createRoute } from "@hono/zod-openapi";
import { ApiError, notFound } from "../errors.ts";
import { NameParamSchema, ProviderIdParamSchema } from "../params.ts";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
} from "../router.ts";
import { providerView } from "../views.ts";

// The provider's model list failures other than invalid_config (409).
const MODEL_LIST_ERROR_CODES = [
	"aborted",
	"network_error",
	"rate_limited",
	"quota_exceeded",
	"authentication_failed",
	"invalid_request",
	"server_error",
	"http_error",
	"stream_error",
	"invalid_response",
	"unknown",
] as const satisfies readonly LlmErrorCode[];

type ModelListErrorCode = (typeof MODEL_LIST_ERROR_CODES)[number];

const listRoute = createRoute({
	method: "get",
	path: "/providers",
	tags: ["providers"],
	summary: "List providers",
	description:
		"API keys stored in secrets.json are never returned; `apiKey.hasSecret` tells whether one is set.",
	responses: {
		200: {
			description: "The providers in config order",
			content: { "application/json": { schema: ProviderSchema.array() } },
		},
		...errorResponses({ 409: ["secrets_invalid"] }),
	},
});

const putRoute = createRoute({
	method: "put",
	path: "/providers/{id}",
	tags: ["providers"],
	summary: "Create or replace a provider",
	description:
		"Changing the type of a chatgpt provider revokes and removes its ChatGPT sign-in.",
	request: {
		params: ProviderIdParamSchema,
		body: {
			content: { "application/json": { schema: ProviderBodySchema } },
			required: true,
		},
	},
	responses: {
		200: {
			description: "The saved provider",
			content: { "application/json": { schema: ProviderSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			409: ["config_invalid", "secrets_invalid"],
		}),
	},
});

const deleteRoute = createRoute({
	method: "delete",
	path: "/providers/{id}",
	tags: ["providers"],
	summary: "Delete a provider",
	description:
		"Presets and conversations that still refer to it are kept; generating with them fails. Deleting a chatgpt provider revokes and removes its ChatGPT sign-in (a failed revocation does not fail the deletion).",
	request: { params: ProviderIdParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses({ 404: ["not_found"], 409: ["config_invalid"] }),
	},
});

const putSecretRoute = createRoute({
	method: "put",
	path: "/secrets/{name}",
	tags: ["secrets"],
	summary: "Set a secret (an API key entered directly)",
	description:
		"The value is stored in secrets.json. No endpoint returns secret values.",
	request: {
		params: NameParamSchema,
		body: {
			content: { "application/json": { schema: SecretBodySchema } },
			required: true,
		},
	},
	responses: {
		204: { description: "Saved" },
		...errorResponses(BODY_ERRORS, { 409: ["secrets_invalid"] }),
	},
});

const deleteSecretRoute = createRoute({
	method: "delete",
	path: "/secrets/{name}",
	tags: ["secrets"],
	summary: "Delete a secret",
	request: { params: NameParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses({ 404: ["not_found"], 409: ["secrets_invalid"] }),
	},
});

const modelsRoute = createRoute({
	method: "get",
	path: "/providers/{id}/models",
	tags: ["providers"],
	summary: "List the provider's models",
	description:
		"Asks the provider's model list API (so it doubles as a connection check) and merges in the models configured by hand. If the API fails, the error is returned with the provider's HTTP status and response in `details` (and the manual models in `details.models`). The manual models are also in `details.models` when the API key cannot be resolved.",
	request: { params: ProviderIdParamSchema },
	responses: {
		200: {
			description: "Manual models first, then the listed ones",
			content: { "application/json": { schema: ModelListSchema } },
		},
		...errorResponses({
			404: ["not_found"],
			409: ["api_key_unavailable", "secrets_invalid", "invalid_config"],
			502: MODEL_LIST_ERROR_CODES,
		}),
	},
});

const REDACTED = "[REDACTED]";

function redact(value: string, secret: string | undefined): string {
	return secret === undefined || secret === ""
		? value
		: value.split(secret).join(REDACTED);
}

function modelListError(
	error: LlmError,
	models: ModelInfo[],
	apiKey: string | undefined,
): ApiError {
	const details: JsonValue = {
		...(error.status === undefined ? {} : { status: error.status }),
		retryable: error.retryable,
		...(error.details === undefined ? {} : { response: error.details }),
		models,
	};
	// Fails to compile when a code is missing from MODEL_LIST_ERROR_CODES.
	const code: ModelListErrorCode | "invalid_config" = error.code;
	// Some providers echo the key back in their error responses.
	return new ApiError(
		code === "invalid_config" ? 409 : 502,
		code,
		redact(error.message, apiKey),
		JSON.parse(redact(JSON.stringify(details), apiKey)),
	);
}

function keyError(
	error: ApiKeyError | SecretsFileError,
	models: ModelInfo[],
): ApiError {
	return error instanceof ApiKeyError
		? new ApiError(409, "api_key_unavailable", error.message, {
				reason: error.code,
				models,
			})
		: new ApiError(409, "secrets_invalid", error.message, { models });
}

export function providerRoutes(deps: AppDeps) {
	const { config, providers } = deps;
	return createRouter()
		.openapi(listRoute, (c) => {
			const list = Object.entries(config.getConfig().providers).map(
				([id, provider]) => providerView(providers, id, provider),
			);
			return c.json(list, 200);
		})
		.openapi(putRoute, async (c) => {
			const { id } = c.req.valid("param");
			const body = c.req.valid("json");
			await providers.put(id, body);
			const saved = providers.get(id) ?? body;
			return c.json(providerView(providers, id, saved), 200);
		})
		.openapi(deleteRoute, async (c) => {
			const { id } = c.req.valid("param");
			if (!(await providers.delete(id))) {
				throw notFound(`provider ${id} not found`);
			}
			return c.body(null, 204);
		})
		.openapi(modelsRoute, async (c) => {
			const { id } = c.req.valid("param");
			if (providers.get(id) === undefined) {
				throw notFound(`provider ${id} not found`);
			}
			const result = await providers.listModels(id, {
				signal: c.req.raw.signal,
				...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
			});
			if (result.keyError !== undefined) {
				throw keyError(result.keyError, result.models);
			}
			if (result.error !== undefined) {
				throw modelListError(result.error, result.models, result.apiKey);
			}
			return c.json({ models: result.models }, 200);
		})
		.openapi(putSecretRoute, (c) => {
			const { name } = c.req.valid("param");
			providers.setSecret(name, c.req.valid("json").value);
			return c.body(null, 204);
		})
		.openapi(deleteSecretRoute, (c) => {
			const { name } = c.req.valid("param");
			if (!providers.deleteSecret(name)) {
				throw notFound(`secret ${name} not found`);
			}
			return c.body(null, 204);
		});
}
