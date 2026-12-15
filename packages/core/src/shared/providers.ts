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

export const ApiKeySourceSchema = z.union([
	z.strictObject({ secret: z.string().min(1) }),
	z.strictObject({ env: z.string().min(1) }),
	z.strictObject({ command: z.array(z.string()).min(1) }),
]);
export type ApiKeySource = z.infer<typeof ApiKeySourceSchema>;

export const ProviderConfigSchema = z
	.strictObject({
		// The display name; the key in `providers` is the provider's ID.
		name: z.string().min(1).optional(),
		type: ProviderTypeSchema,
		baseURL: z.string().optional(),
		headers: z.record(z.string(), z.string()).optional(),
		apiKey: ApiKeySourceSchema.optional(),
		models: z.array(z.string()).optional(),
	})
	.superRefine((provider, ctx) => {
		if (hasConnectionFields(provider.type)) return;
		for (const key of CONNECTION_FIELDS) {
			if (provider[key] !== undefined) {
				ctx.addIssue({
					code: "custom",
					message: `${provider.type} providers cannot have ${key}`,
					path: [key],
				});
			}
		}
	});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

// How a provider is named to the user: its display name, else its ID.
export function providerLabel(id: string, provider: ProviderConfig): string {
	return provider.name ?? id;
}
