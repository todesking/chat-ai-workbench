import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { LlmConfigError } from "../errors.ts";
import { type ProviderDriver, sdkSettings, unchangedCall } from "./driver.ts";
import { listOpenAIModels } from "./openai.ts";

// providerOptions / providerMetadata key for openai-compatible providers.
export const OPENAI_COMPATIBLE_PROVIDER_NAME = "openaiCompatible";

// No defaultBaseURL: the config must give one.
export const openaiCompatibleDriver: ProviderDriver = {
	createModel(provider, modelId, fetch) {
		const baseURL = provider.baseURL;
		if (baseURL === undefined || baseURL === "") {
			throw new LlmConfigError("openai-compatible providers require a baseURL");
		}
		return createOpenAICompatible({
			...sdkSettings(provider, fetch),
			baseURL,
			apiKey: provider.apiKey,
			name: OPENAI_COMPATIBLE_PROVIDER_NAME,
			includeUsage: true,
		})(modelId);
	},
	listRemoteModels: listOpenAIModels,
	prepareCall: unchangedCall,
};
