import { createOpenAI } from "@ai-sdk/openai";
import {
	type GenerationParams,
	REASONING_LEVELS,
	type ReasoningLevel,
} from "@caw/shared";
import * as z from "zod";
import type {
	ProviderCall,
	ProviderCallSettings,
	ProviderDriver,
} from "./driver.ts";
import { withCompaction } from "./openai-compaction.ts";
import { openaiHostedTools } from "./openai-web-search.ts";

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
	settings: ProviderCallSettings,
): NonNullable<ProviderCall["providerOptions"]> {
	const openai = options?.openai ?? {};
	const include = Array.isArray(openai.include)
		? openai.include.filter((value) => value !== ENCRYPTED_REASONING)
		: [];
	return {
		...options,
		openai: {
			...withCompaction(openai, settings),
			store: false,
			include: [...include, ENCRYPTED_REASONING],
		},
	};
}

// The plan route rejects temperature, top_p and max_output_tokens; the
// other common params are not sent by the Responses API anyway.
const SUPPORTED_PARAMS = [
	"reasoning",
] as const satisfies readonly (keyof GenerationParams)[];

function copyParam<K extends keyof GenerationParams>(
	from: GenerationParams,
	to: GenerationParams,
	key: K,
): void {
	const value = from[key];
	if (value !== undefined) to[key] = value;
}

function chatgptParams(params: GenerationParams = {}): GenerationParams {
	const supported: GenerationParams = {};
	for (const key of SUPPORTED_PARAMS) copyParam(params, supported, key);
	return supported;
}

const ChatGptOptionsSchema = z.object({
	textVerbosity: z
		.enum(["low", "medium", "high"])
		.optional()
		.describe("How detailed the reply is"),
	reasoningSummary: z
		.enum(["auto", "concise", "detailed"])
		.optional()
		.describe(
			"The summary of the reasoning to return. When only the reasoning level is set, detailed is sent",
		),
	reasoningContext: z
		.enum(["current_turn", "all_turns"])
		.optional()
		.describe("Whether the model uses the reasoning of earlier turns"),
	serviceTier: z
		.enum(["priority"])
		.optional()
		.describe(
			"Faster processing (Fast), which may use up more of the plan's usage limit",
		),
});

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
	prepareCall: (call, settings) => ({
		params: chatgptParams(call.params),
		providerOptions: chatgptProviderOptions(call.providerOptions, settings),
	}),
	supportedParams: SUPPORTED_PARAMS,
	options: { namespace: "openai", schema: ChatGptOptionsSchema },
	supportsCompaction: true,
	hostedTools: openaiHostedTools,
};
