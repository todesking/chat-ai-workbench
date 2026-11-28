import { createGoogle } from "@ai-sdk/google";
import * as z from "zod";
import type { RemoteModel } from "../models.ts";
import {
	MAX_MODEL_PAGES,
	type ProviderDriver,
	sdkSettings,
	unchangedCall,
} from "./driver.ts";

const GoogleModelsSchema = z.looseObject({
	models: z
		.array(
			z.looseObject({
				name: z.string(),
				displayName: z.string().optional(),
				supportedGenerationMethods: z.array(z.string()).optional(),
			}),
		)
		.optional(),
	nextPageToken: z.string().optional(),
});

export const googleDriver: ProviderDriver = {
	defaultBaseURL: "https://generativelanguage.googleapis.com/v1beta",
	apiKeyHeader: "x-goog-api-key",
	createModel: (provider, modelId, fetch) =>
		createGoogle(sdkSettings(provider, fetch))(modelId),
	async listRemoteModels(client) {
		const models: RemoteModel[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_MODEL_PAGES; page++) {
			const params = new URLSearchParams({ pageSize: "1000" });
			if (pageToken !== undefined) params.set("pageToken", pageToken);
			const body = await client.getJson(
				`/models?${params}`,
				GoogleModelsSchema,
			);
			for (const model of body.models ?? []) {
				const methods = model.supportedGenerationMethods;
				if (methods !== undefined && !methods.includes("generateContent")) {
					continue;
				}
				models.push({
					id: model.name.replace(/^models\//, ""),
					...(model.displayName === undefined
						? {}
						: { displayName: model.displayName }),
				});
			}
			if (body.nextPageToken === undefined || body.nextPageToken === "") {
				break;
			}
			pageToken = body.nextPageToken;
		}
		return models;
	},
	prepareCall: unchangedCall,
};
