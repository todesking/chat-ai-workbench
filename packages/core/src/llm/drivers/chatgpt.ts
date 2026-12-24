import { createOpenAI } from "@ai-sdk/openai";
import { REASONING_LEVELS, type ReasoningLevel } from "@caw/shared";
import * as z from "zod";
import type { ProviderCall, ProviderDriver } from "./driver.ts";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

const ChatGptModelsSchema = z.looseObject({
	models: z.array(
		z.looseObject({
			slug: z.string(),
			display_name: z.string().optional(),
			visibility: z.string().optional(),
			// Undocumented, so an unexpected shape must not fail the list.
			supported_reasoning_levels: z
				.array(z.looseObject({ effort: z.string() }))
				.catch([]),
		}),
	),
});

const ENCRYPTED_REASONING = "reasoning.encrypted_content";

// The ChatGPT plan route requires store: false, so reasoning is sent back
// encrypted; these settings override the configured ones.
function chatgptProviderOptions(
	options: ProviderCall["providerOptions"],
): NonNullable<ProviderCall["providerOptions"]> {
	const openai = options?.openai ?? {};
	const include = Array.isArray(openai.include)
		? openai.include.filter((value) => value !== ENCRYPTED_REASONING)
		: [];
	return {
		...options,
		openai: {
			...openai,
			store: false,
			include: [...include, ENCRYPTED_REASONING],
		},
	};
}

// The plan route rejects temperature, top_p and max_output_tokens; the
// other common params are not sent by the Responses API anyway.
function chatgptParams(params: ProviderCall["params"]): ProviderCall["params"] {
	return params?.reasoning === undefined ? {} : { reasoning: params.reasoning };
}

// The API's list lacks "none", which it accepts, and has levels it rejects,
// such as "ultra".
function reasoningLevels(efforts: readonly string[]): ReasoningLevel[] {
	const listed = REASONING_LEVELS.filter((level) => efforts.includes(level));
	return listed.length === 0
		? []
		: REASONING_LEVELS.filter(
				(level) => level === "none" || listed.includes(level),
			);
}

// The Responses API with the ChatGPT access token as the key. The provider
// takes no connection settings (see hasConnectionFields).
export const chatgptDriver: ProviderDriver = {
	defaultBaseURL: DEFAULT_BASE_URL,
	createModel: (provider, modelId, fetch) =>
		createOpenAI({
			baseURL: provider.baseURL ?? DEFAULT_BASE_URL,
			apiKey: provider.apiKey ?? "",
			fetch,
		})(modelId),
	async listRemoteModels(client) {
		const body = await client.getJson("/models", ChatGptModelsSchema);
		return body.models
			.filter((model) => model.visibility === "list")
			.map((model) => {
				const levels = reasoningLevels(
					model.supported_reasoning_levels.map(({ effort }) => effort),
				);
				return {
					id: model.slug,
					...(model.display_name === undefined
						? {}
						: { displayName: model.display_name }),
					...(levels.length === 0 ? {} : { reasoningLevels: levels }),
				};
			});
	},
	prepareCall: (call) => ({
		params: chatgptParams(call.params),
		providerOptions: chatgptProviderOptions(call.providerOptions),
	}),
};
