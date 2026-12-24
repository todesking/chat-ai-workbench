import { createOpenAI } from "@ai-sdk/openai";
import * as z from "zod";
import type { ModelListClient, RemoteModel } from "../models.ts";
import {
	type ProviderCall,
	type ProviderCallSettings,
	type ProviderDriver,
	sdkSettings,
} from "./driver.ts";
import { withCompaction } from "./openai-compaction.ts";
import { openaiHostedTools } from "./openai-web-search.ts";

const OpenAIModelsSchema = z.looseObject({
	data: z.array(z.looseObject({ id: z.string() })),
});

// The `GET /models` list of the OpenAI API, also served by compatible APIs.
export async function listOpenAIModels(
	client: ModelListClient,
): Promise<RemoteModel[]> {
	const body = await client.getJson("/models", OpenAIModelsSchema);
	return body.data.map((model) => ({ id: model.id }));
}

// With `store` on, the SDK sends earlier output back as references to what
// OpenAI has stored. With it off, the SDK sends the output itself, and asks
// reasoning models for encrypted reasoning.
function prepareOpenAICall(
	call: ProviderCall,
	settings: ProviderCallSettings,
): ProviderCall {
	const openai = call.providerOptions?.openai ?? {};
	return {
		...call,
		providerOptions: {
			...call.providerOptions,
			openai: {
				...withCompaction(openai, settings),
				store: openai.store ?? false,
			},
		},
	};
}

export const openaiDriver: ProviderDriver = {
	defaultBaseURL: "https://api.openai.com/v1",
	createModel: (provider, modelId, fetch) =>
		createOpenAI(sdkSettings(provider, fetch))(modelId),
	listRemoteModels: listOpenAIModels,
	prepareCall: prepareOpenAICall,
	supportsCompaction: true,
	hostedTools: openaiHostedTools,
};
