import type { LanguageModel } from "ai";
import type { GenerationSettings } from "../../shared/settings.ts";
import type { ModelListClient, RemoteModel } from "../models.ts";
import type { FetchFunction, ResolvedProvider } from "../types.ts";

export type ProviderCall = {
	params: GenerationSettings["params"];
	providerOptions: GenerationSettings["providerOptions"];
};

// The settings a driver may look at to adjust a call.
export type ProviderCallSettings = Pick<
	GenerationSettings,
	"model" | "extraBody"
>;

// What differs between provider types.
export type ProviderDriver = {
	// Used when the provider config has no baseURL.
	defaultBaseURL?: string;
	// The header carrying the API key in model list requests; the default is
	// `authorization: Bearer <key>`.
	apiKeyHeader?: string;
	createModel(
		provider: ResolvedProvider,
		modelId: string,
		fetch: FetchFunction,
	): LanguageModel;
	listRemoteModels(client: ModelListClient): Promise<RemoteModel[]>;
	// Adjusts the params and providerOptions sent to the provider.
	prepareCall(call: ProviderCall, settings: ProviderCallSettings): ProviderCall;
};

export const MAX_MODEL_PAGES = 20;

export function unchangedCall(call: ProviderCall): ProviderCall {
	return call;
}

// An empty key keeps the SDK from falling back to its own env variables;
// key resolution is done by ApiKeyResolver.
export function sdkSettings(provider: ResolvedProvider, fetch: FetchFunction) {
	return {
		baseURL: provider.baseURL,
		apiKey: provider.apiKey ?? "",
		headers: provider.headers,
		fetch,
	};
}
