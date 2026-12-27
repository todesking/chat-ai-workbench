import type {
	GenerationParams,
	GenerationSettings,
	JsonObject,
} from "@caw/shared";
import type { LanguageModel, ToolSet } from "ai";
import type * as z from "zod";
import type { ModelListClient, RemoteModel } from "../models.ts";
import type { FetchFunction, LlmRequest, ResolvedProvider } from "../types.ts";

export type ProviderCall = {
	params: GenerationSettings["params"];
	providerOptions: GenerationSettings["providerOptions"];
};

// The settings a driver may look at to adjust a call.
export type ProviderCallSettings = Pick<
	GenerationSettings,
	"model" | "extraBody" | "compactThreshold"
> &
	Pick<LlmRequest, "disableCompaction">;

// Builds the SDK's tool from the options, valid for the tool's schema.
export type HostedToolFactory = (options: JsonObject) => ToolSet[string];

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
	// The common params sent to the provider, when it does not take them all.
	supportedParams?: readonly (keyof GenerationParams)[];
	// The options to offer for editing, under `namespace` in providerOptions.
	// Settings are not checked against the schema.
	options?: { namespace: string; schema: z.ZodObject };
	// Whether `prepareCall` applies `compactThreshold`, and the provider takes
	// back the compaction parts it wrote. `disableCompaction` is to be applied
	// without this too, when `providerOptions` can ask for a compaction.
	supportsCompaction?: boolean;
	// The tools the provider runs itself, by the name they have in the tool
	// registry. Calls the provider runs of any other tool are ignored.
	hostedTools?: Readonly<Record<string, HostedToolFactory>>;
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
