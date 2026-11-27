import * as z from "zod";
import {
	codeForStatus,
	errorMessageWithHint,
	isRetryableStatus,
	normalizeError,
	parseErrorBody,
} from "./errors.ts";
import { DEFAULT_BASE_URLS } from "./providers.ts";
import type { FetchFunction, LlmError, ResolvedProvider } from "./types.ts";

export type ModelInfo = {
	id: string;
	displayName?: string;
	// Listed in the provider config's `models` (added by hand).
	manual: boolean;
};

export type ModelListResult = {
	models: ModelInfo[];
	// Set when the provider's list API failed; `models` then holds only the
	// manual entries.
	error?: LlmError;
};

export type ListModelsOptions = {
	fetch?: FetchFunction;
	signal?: AbortSignal;
};

type RemoteModel = { id: string; displayName?: string };

const MAX_PAGES = 20;

const OpenAIModelsSchema = z.looseObject({
	data: z.array(z.looseObject({ id: z.string() })),
});

const ChatGptModelsSchema = z.looseObject({
	models: z.array(
		z.looseObject({
			slug: z.string(),
			display_name: z.string().optional(),
			visibility: z.string().optional(),
		}),
	),
});

const AnthropicModelsSchema = z.looseObject({
	data: z.array(
		z.looseObject({ id: z.string(), display_name: z.string().optional() }),
	),
	has_more: z.boolean().optional(),
	last_id: z.string().nullish(),
});

const GoogleModelsSchema = z.looseObject({
	models: z
		.array(
			z.looseObject({
				name: z.string(),
				displayName: z.string().optional(),
				supportedGenerationMethods: z.array(z.string()).optional(),
			}),
		)
		.optional(),
	nextPageToken: z.string().optional(),
});

class ModelListError extends Error {
	readonly error: LlmError;

	constructor(error: LlmError) {
		super(error.message);
		this.error = error;
	}
}

function baseURL(provider: ResolvedProvider): string {
	const url =
		provider.baseURL ??
		(provider.type === "openai-compatible"
			? undefined
			: DEFAULT_BASE_URLS[provider.type]);
	if (url === undefined || url === "") {
		throw new ModelListError({
			code: "invalid_config",
			message: "openai-compatible providers require a baseURL",
			retryable: false,
		});
	}
	return url.replace(/\/+$/, "");
}

function authHeaders(provider: ResolvedProvider): Record<string, string> {
	const key = provider.apiKey;
	if (key === undefined || key === "") return {};
	switch (provider.type) {
		case "anthropic":
			return { "x-api-key": key };
		case "google":
			return { "x-goog-api-key": key };
		default:
			return { authorization: `Bearer ${key}` };
	}
}

async function getJson<T>(
	url: string,
	headers: Record<string, string>,
	schema: z.ZodType<T>,
	options: ListModelsOptions,
): Promise<T> {
	const fetch = options.fetch ?? globalThis.fetch;
	const response = await fetch(url, {
		method: "GET",
		headers,
		...(options.signal === undefined ? {} : { signal: options.signal }),
	});
	const text = await response.text();
	if (!response.ok) {
		const details = parseErrorBody(text);
		throw new ModelListError({
			code: codeForStatus(response.status, text),
			message: errorMessageWithHint(
				`Model list request failed with HTTP ${response.status}`,
				text,
			),
			status: response.status,
			...(details === undefined ? {} : { details }),
			retryable: isRetryableStatus(response.status, text),
		});
	}
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		json = undefined;
	}
	const result = schema.safeParse(json);
	if (!result.success) {
		throw new ModelListError({
			code: "invalid_response",
			message: "Unexpected model list response",
			...(text === "" ? {} : { details: parseErrorBody(text) }),
			retryable: false,
		});
	}
	return result.data;
}

async function fetchRemoteModels(
	provider: ResolvedProvider,
	options: ListModelsOptions,
): Promise<RemoteModel[]> {
	const base = baseURL(provider);
	const headers = { ...authHeaders(provider), ...provider.headers };
	switch (provider.type) {
		case "openai":
		case "openai-compatible": {
			const body = await getJson(
				`${base}/models`,
				headers,
				OpenAIModelsSchema,
				options,
			);
			return body.data.map((model) => ({ id: model.id }));
		}
		case "chatgpt": {
			const body = await getJson(
				`${base}/models`,
				headers,
				ChatGptModelsSchema,
				options,
			);
			return body.models
				.filter((model) => model.visibility === "list")
				.map((model) => ({
					id: model.slug,
					...(model.display_name === undefined
						? {}
						: { displayName: model.display_name }),
				}));
		}
		case "anthropic": {
			const models: RemoteModel[] = [];
			let after: string | undefined;
			for (let page = 0; page < MAX_PAGES; page++) {
				const params = new URLSearchParams({ limit: "1000" });
				if (after !== undefined) params.set("after_id", after);
				const body = await getJson(
					`${base}/models?${params}`,
					{ "anthropic-version": "2023-06-01", ...headers },
					AnthropicModelsSchema,
					options,
				);
				for (const model of body.data) {
					models.push({
						id: model.id,
						...(model.display_name === undefined
							? {}
							: { displayName: model.display_name }),
					});
				}
				if (!body.has_more || body.last_id == null) break;
				after = body.last_id;
			}
			return models;
		}
		case "google": {
			const models: RemoteModel[] = [];
			let pageToken: string | undefined;
			for (let page = 0; page < MAX_PAGES; page++) {
				const params = new URLSearchParams({ pageSize: "1000" });
				if (pageToken !== undefined) params.set("pageToken", pageToken);
				const body = await getJson(
					`${base}/models?${params}`,
					headers,
					GoogleModelsSchema,
					options,
				);
				for (const model of body.models ?? []) {
					const methods = model.supportedGenerationMethods;
					if (methods !== undefined && !methods.includes("generateContent")) {
						continue;
					}
					models.push({
						id: model.name.replace(/^models\//, ""),
						...(model.displayName === undefined
							? {}
							: { displayName: model.displayName }),
					});
				}
				if (body.nextPageToken === undefined || body.nextPageToken === "") {
					break;
				}
				pageToken = body.nextPageToken;
			}
			return models;
		}
	}
}

// Manual models come first in config order, followed by the listed ones.
export function mergeModels(
	remote: readonly RemoteModel[],
	manual: readonly string[],
): ModelInfo[] {
	const byId = new Map<string, ModelInfo>();
	for (const id of manual) {
		if (!byId.has(id)) byId.set(id, { id, manual: true });
	}
	for (const model of remote) {
		const existing = byId.get(model.id);
		if (existing === undefined) {
			byId.set(model.id, { ...model, manual: false });
		} else if (
			existing.displayName === undefined &&
			model.displayName !== undefined
		) {
			existing.displayName = model.displayName;
		}
	}
	return [...byId.values()];
}

export async function listModels(
	provider: ResolvedProvider,
	manualModels: readonly string[] = [],
	options: ListModelsOptions = {},
): Promise<ModelListResult> {
	try {
		const remote = await fetchRemoteModels(provider, options);
		return { models: mergeModels(remote, manualModels) };
	} catch (error) {
		return {
			models: mergeModels([], manualModels),
			error:
				error instanceof ModelListError
					? error.error
					: normalizeError(error, options.signal),
		};
	}
}
