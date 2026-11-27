import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import type { ConfigStore } from "../config/store.ts";
import { LlmConfigError } from "./errors.ts";
import type { FetchFunction, ResolvedProvider } from "./types.ts";

// providerOptions / providerMetadata key for openai-compatible providers.
export const OPENAI_COMPATIBLE_PROVIDER_NAME = "openaiCompatible";

export const DEFAULT_BASE_URLS = {
	anthropic: "https://api.anthropic.com/v1",
	openai: "https://api.openai.com/v1",
	google: "https://generativelanguage.googleapis.com/v1beta",
	chatgpt: "https://api.openai.com/v1",
} as const;

export function createLanguageModel(
	provider: ResolvedProvider,
	modelId: string,
	fetch: FetchFunction,
): LanguageModel {
	// An empty key keeps the SDK from falling back to its own env variables;
	// key resolution is done by ApiKeyResolver.
	const common = {
		baseURL: provider.baseURL,
		apiKey: provider.apiKey ?? "",
		headers: provider.headers,
		fetch,
	};
	switch (provider.type) {
		case "anthropic":
			return createAnthropic(common)(modelId);
		case "openai":
			return createOpenAI(common)(modelId);
		case "google":
			return createGoogle(common)(modelId);
		// The Responses API with the ChatGPT access token as the key.
		case "chatgpt":
			return createOpenAI({
				baseURL: provider.baseURL ?? DEFAULT_BASE_URLS.chatgpt,
				apiKey: provider.apiKey ?? "",
				fetch,
			})(modelId);
		case "openai-compatible": {
			const baseURL = provider.baseURL;
			if (baseURL === undefined || baseURL === "") {
				throw new LlmConfigError(
					"openai-compatible providers require a baseURL",
				);
			}
			return createOpenAICompatible({
				...common,
				baseURL,
				apiKey: provider.apiKey,
				name: OPENAI_COMPATIBLE_PROVIDER_NAME,
				includeUsage: true,
			})(modelId);
		}
	}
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
	if (config.type === "chatgpt") {
		return {
			type: "chatgpt",
			baseURL: DEFAULT_BASE_URLS.chatgpt,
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
