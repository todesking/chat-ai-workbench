import * as z from "zod";

export const ProviderTypeSchema = z.enum([
	"anthropic",
	"openai",
	"google",
	"openai-compatible",
	"chatgpt",
]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const CONNECTION_FIELDS = ["baseURL", "headers", "apiKey"] as const;
export type ConnectionField = (typeof CONNECTION_FIELDS)[number];

type ProviderTypeTraits = {
	// Whether the provider takes the connection settings (CONNECTION_FIELDS).
	connectionFields: boolean;
};

const PROVIDER_TYPE_TRAITS: Record<ProviderType, ProviderTypeTraits> = {
	anthropic: { connectionFields: true },
	openai: { connectionFields: true },
	google: { connectionFields: true },
	"openai-compatible": { connectionFields: true },
	// A fixed endpoint with the ChatGPT sign-in instead of an API key.
	chatgpt: { connectionFields: false },
};

export function hasConnectionFields(type: ProviderType): boolean {
	return PROVIDER_TYPE_TRAITS[type].connectionFields;
}
