import type * as z from "zod";
import { type ProviderDriver, providerDriver } from "./drivers/index.ts";
import {
	codeForStatus,
	errorMessageWithHint,
	isRetryableStatus,
	normalizeError,
	parseErrorBody,
} from "./errors.ts";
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

export type RemoteModel = { id: string; displayName?: string };

// Model list requests to the provider's base URL, with its auth and
// configured headers; `headers` go under them.
export type ModelListClient = {
	getJson<T>(
		path: string,
		schema: z.ZodType<T>,
		headers?: Record<string, string>,
	): Promise<T>;
};

class ModelListError extends Error {
	readonly error: LlmError;

	constructor(error: LlmError) {
		super(error.message);
		this.error = error;
	}
}

function baseURL(provider: ResolvedProvider, driver: ProviderDriver): string {
	const url = provider.baseURL ?? driver.defaultBaseURL;
	if (url === undefined || url === "") {
		throw new ModelListError({
			code: "invalid_config",
			message: `${provider.type} providers require a baseURL`,
			retryable: false,
		});
	}
	return url.replace(/\/+$/, "");
}

function authHeaders(
	provider: ResolvedProvider,
	driver: ProviderDriver,
): Record<string, string> {
	const key = provider.apiKey;
	if (key === undefined || key === "") return {};
	return driver.apiKeyHeader === undefined
		? { authorization: `Bearer ${key}` }
		: { [driver.apiKeyHeader]: key };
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
	const driver = providerDriver(provider.type);
	const base = baseURL(provider, driver);
	const headers = { ...authHeaders(provider, driver), ...provider.headers };
	return driver.listRemoteModels({
		getJson: (path, schema, extraHeaders) =>
			getJson(
				`${base}${path}`,
				{ ...extraHeaders, ...headers },
				schema,
				options,
			),
	});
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
