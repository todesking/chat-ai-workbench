import {
	type ProviderSchema,
	type ProviderType,
	ProviderTypeSchema,
} from "@caw/shared";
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

// Whether providers of the type run the tool themselves.
export function hasHostedTool(type: ProviderType, tool: string): boolean {
	return Object.hasOwn(providerDriver(type).hostedTools ?? {}, tool);
}

export function hostedToolProviderTypes(tool: string): ProviderType[] {
	return ProviderTypeSchema.options.filter((type) => hasHostedTool(type, tool));
}

export function supportsCompaction(type: ProviderType): boolean {
	return providerDriver(type).supportsCompaction === true;
}

// What the provider type declares about the generation settings it takes.
export function providerDeclaration(
	type: ProviderType,
): Pick<
	z.infer<typeof ProviderSchema>,
	"supportedParams" | "options" | "supportsCompaction"
> {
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
		...(supportsCompaction(type) ? { supportsCompaction: true } : {}),
	};
}
