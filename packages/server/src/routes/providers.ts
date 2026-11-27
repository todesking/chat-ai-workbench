import {
	consoleLogger,
	type JsonValue,
	type LlmError,
	listModels,
	type ModelInfo,
	resolveProvider,
} from "@caw/core";
import { createRoute } from "@hono/zod-openapi";
import { ApiError, notFound } from "../errors.ts";
import {
	type AppDeps,
	conflictResponse,
	createRouter,
	errorResponses,
} from "../router.ts";
import {
	ErrorSchema,
	ModelListSchema,
	NameParamSchema,
	ProviderBodySchema,
	ProviderSchema,
	SecretBodySchema,
} from "../schemas.ts";
import { providerView } from "../views.ts";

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
		...errorResponses,
		...conflictResponse,
	},
});

const putRoute = createRoute({
	method: "put",
	path: "/providers/{name}",
	tags: ["providers"],
	summary: "Create or replace a provider",
	description:
		"Changing the type of a chatgpt provider revokes and removes its ChatGPT sign-in.",
	request: {
		params: NameParamSchema,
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
		...errorResponses,
		...conflictResponse,
	},
});

const deleteRoute = createRoute({
	method: "delete",
	path: "/providers/{name}",
	tags: ["providers"],
	summary: "Delete a provider",
	description:
		"Presets and conversations that still refer to it are kept; generating with them fails. Deleting a chatgpt provider revokes and removes its ChatGPT sign-in (a failed revocation does not fail the deletion).",
	request: { params: NameParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses,
		...conflictResponse,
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
		...errorResponses,
		...conflictResponse,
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
		...errorResponses,
		...conflictResponse,
	},
});

const modelsRoute = createRoute({
	method: "get",
	path: "/providers/{name}/models",
	tags: ["providers"],
	summary: "List the provider's models",
	description:
		"Asks the provider's model list API (so it doubles as a connection check) and merges in the models configured by hand. If the API fails, the error is returned with the provider's HTTP status and response in `details` (and the manual models in `details.models`).",
	request: { params: NameParamSchema },
	responses: {
		200: {
			description: "Manual models first, then the listed ones",
			content: { "application/json": { schema: ModelListSchema } },
		},
		...errorResponses,
		...conflictResponse,
		502: {
			description: "The provider's model list API failed",
			content: { "application/json": { schema: ErrorSchema } },
		},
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
	// Some providers echo the key back in their error responses.
	return new ApiError(
		error.code === "invalid_config" ? 409 : 502,
		error.code,
		redact(error.message, apiKey),
		JSON.parse(redact(JSON.stringify(details), apiKey)),
	);
}

export function providerRoutes(deps: AppDeps) {
	const { config, chatgptAuth } = deps;
	const logger = deps.logger ?? consoleLogger;
	const providerType = (name: string) => {
		const { providers } = config.getConfig();
		return Object.hasOwn(providers, name) ? providers[name]?.type : undefined;
	};
	// Revocation failures are logged by ChatGptAuth; they never fail the
	// change to the provider.
	const removeChatGptSignIn = async (name: string) => {
		try {
			await chatgptAuth.remove(name);
		} catch (error) {
			logger.warn(
				`Failed to remove the ChatGPT sign-in of provider "${name}": ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	};
	return createRouter()
		.openapi(listRoute, (c) => {
			const providers = Object.entries(config.getConfig().providers).map(
				([name, provider]) => providerView(config, name, provider),
			);
			return c.json(providers, 200);
		})
		.openapi(putRoute, async (c) => {
			const { name } = c.req.valid("param");
			const body = c.req.valid("json");
			const previousType = providerType(name);
			config.putProvider(name, body);
			if (previousType === "chatgpt" && body.type !== "chatgpt") {
				await removeChatGptSignIn(name);
			}
			const saved = config.getConfig().providers[name] ?? body;
			return c.json(providerView(config, name, saved), 200);
		})
		.openapi(deleteRoute, async (c) => {
			const { name } = c.req.valid("param");
			const previousType = providerType(name);
			if (!config.deleteProvider(name)) {
				throw notFound(`provider ${name} not found`);
			}
			if (previousType === "chatgpt") await removeChatGptSignIn(name);
			return c.body(null, 204);
		})
		.openapi(modelsRoute, async (c) => {
			const { name } = c.req.valid("param");
			const { providers } = config.getConfig();
			const provider = Object.hasOwn(providers, name)
				? providers[name]
				: undefined;
			if (provider === undefined) throw notFound(`provider ${name} not found`);
			const resolved = await resolveProvider(config, name);
			const result = await listModels(resolved, provider.models ?? [], {
				signal: c.req.raw.signal,
				...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
			});
			if (result.error !== undefined) {
				// A key from a command may have expired.
				if (result.error.code === "authentication_failed") {
					config.invalidateApiKey(name);
				}
				throw modelListError(result.error, result.models, resolved.apiKey);
			}
			return c.json({ models: result.models }, 200);
		})
		.openapi(putSecretRoute, (c) => {
			const { name } = c.req.valid("param");
			config.setSecret(name, c.req.valid("json").value);
			return c.body(null, 204);
		})
		.openapi(deleteSecretRoute, (c) => {
			const { name } = c.req.valid("param");
			if (!config.deleteSecret(name)) {
				throw notFound(`secret ${name} not found`);
			}
			return c.body(null, 204);
		});
}
