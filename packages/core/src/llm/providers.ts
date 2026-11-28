import type { LanguageModel } from "ai";
import { providerDriver } from "./drivers/index.ts";
import type { FetchFunction, ResolvedProvider } from "./types.ts";

export { OPENAI_COMPATIBLE_PROVIDER_NAME } from "./drivers/index.ts";

export function createLanguageModel(
	provider: ResolvedProvider,
	modelId: string,
	fetch: FetchFunction,
): LanguageModel {
	return providerDriver(provider.type).createModel(provider, modelId, fetch);
}
