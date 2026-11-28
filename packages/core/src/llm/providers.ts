import type { LanguageModel } from "ai";
import type { ConfigStore } from "../config/store.ts";
import { hasConnectionFields } from "../shared/providers.ts";
import { providerDriver } from "./drivers/index.ts";
import { LlmConfigError } from "./errors.ts";
import type { FetchFunction, ResolvedProvider } from "./types.ts";

export { OPENAI_COMPATIBLE_PROVIDER_NAME } from "./drivers/index.ts";

export function createLanguageModel(
	provider: ResolvedProvider,
	modelId: string,
	fetch: FetchFunction,
): LanguageModel {
	return providerDriver(provider.type).createModel(provider, modelId, fetch);
}

export async function resolveProvider(
	store: Pick<ConfigStore, "getConfig" | "resolveApiKey">,
	name: string,
): Promise<ResolvedProvider> {
	const apiKey = await store.resolveApiKey(name);
	const config = store.getConfig().providers[name];
	if (config === undefined) {
		throw new LlmConfigError(`Provider ${name} not found`);
	}
	if (!hasConnectionFields(config.type)) {
		const baseURL = providerDriver(config.type).defaultBaseURL;
		return {
			type: config.type,
			...(baseURL === undefined ? {} : { baseURL }),
			...(apiKey === undefined ? {} : { apiKey }),
		};
	}
	return {
		type: config.type,
		...(config.baseURL === undefined ? {} : { baseURL: config.baseURL }),
		...(config.headers === undefined ? {} : { headers: config.headers }),
		...(apiKey === undefined ? {} : { apiKey }),
	};
}
