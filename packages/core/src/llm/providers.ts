import type { ProviderSchema, ProviderType } from "@caw/shared";
import type { LanguageModel } from "ai";
import type * as z from "zod";
import { jsonSchemaOf } from "../json-schema.ts";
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

// What the provider type declares about the generation settings it takes.
export function providerDeclaration(
	type: ProviderType,
): Pick<z.infer<typeof ProviderSchema>, "supportedParams" | "options"> {
	const { supportedParams, options } = providerDriver(type);
	return {
		...(supportedParams === undefined
			? {}
			: { supportedParams: [...supportedParams] }),
		...(options === undefined
			? {}
			: {
					options: {
						namespace: options.namespace,
						schema: jsonSchemaOf(options.schema),
					},
				}),
	};
}
