import { createAnthropic } from "@ai-sdk/anthropic";
import * as z from "zod";
import type { RemoteModel } from "../models.ts";
import {
	MAX_MODEL_PAGES,
	type ProviderDriver,
	sdkSettings,
	unchangedCall,
} from "./driver.ts";

const AnthropicModelsSchema = z.looseObject({
	data: z.array(
		z.looseObject({ id: z.string(), display_name: z.string().optional() }),
	),
	has_more: z.boolean().optional(),
	last_id: z.string().nullish(),
});

export const anthropicDriver: ProviderDriver = {
	defaultBaseURL: "https://api.anthropic.com/v1",
	apiKeyHeader: "x-api-key",
	createModel: (provider, modelId, fetch) =>
		createAnthropic(sdkSettings(provider, fetch))(modelId),
	async listRemoteModels(client) {
		const models: RemoteModel[] = [];
		let after: string | undefined;
		for (let page = 0; page < MAX_MODEL_PAGES; page++) {
			const params = new URLSearchParams({ limit: "1000" });
			if (after !== undefined) params.set("after_id", after);
			const body = await client.getJson(
				`/models?${params}`,
				AnthropicModelsSchema,
				{ "anthropic-version": "2023-06-01" },
			);
			for (const model of body.data) {
				models.push({
					id: model.id,
					...(model.display_name === undefined
						? {}
						: { displayName: model.display_name }),
				});
			}
			if (!body.has_more || body.last_id == null) break;
			after = body.last_id;
		}
		return models;
	},
	prepareCall: unchangedCall,
};
