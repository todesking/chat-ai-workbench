import { createOpenAI } from "@ai-sdk/openai";
import * as z from "zod";
import type { ModelListClient, RemoteModel } from "../models.ts";
import { type ProviderDriver, sdkSettings, unchangedCall } from "./driver.ts";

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

export const openaiDriver: ProviderDriver = {
	defaultBaseURL: "https://api.openai.com/v1",
	createModel: (provider, modelId, fetch) =>
		createOpenAI(sdkSettings(provider, fetch))(modelId),
	listRemoteModels: listOpenAIModels,
	prepareCall: unchangedCall,
};
