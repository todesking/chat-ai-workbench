import * as z from "zod";
import { JsonObjectSchema } from "./json-value.ts";
import { TimestampSchema } from "./schema-helpers.ts";
import { GenerationParamsSchema, ReasoningLevelSchema } from "./settings.ts";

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

export const ApiKeySourceViewSchema = z
	.union([
		z.object({
			secret: z.string(),
			hasSecret: z.boolean().meta({
				description: "Whether secrets.json holds a value for the name",
			}),
		}),
		z.object({ env: z.string() }),
		z.object({ command: z.array(z.string()) }),
	])
	.meta({ id: "ApiKeySourceView" });

export const ProviderSchema = z
	.object({
		id: z.string().meta({
			description:
				"The key in config.json, which generations and presets refer to; it never changes",
		}),
		name: z.string().nullable().meta({
			description: "The display name; null when the ID is shown instead",
		}),
		type: ProviderTypeSchema,
		baseURL: z.string().optional(),
		headers: z.record(z.string(), z.string()).optional(),
		apiKey: ApiKeySourceViewSchema.optional(),
		models: z.array(z.string()).optional(),
		supportedParams: z.array(GenerationParamsSchema.keyof()).optional().meta({
			description:
				"The keys of `params` in the generation settings that are sent to the provider; the others are dropped. Absent when the provider's type does not declare them",
		}),
		options: z
			.object({
				namespace: z.string().meta({
					description:
						"The key in `providerOptions` of the generation settings that holds the options",
				}),
				schema: JsonObjectSchema.meta({
					description: "The JSON Schema of the options, an object",
				}),
			})
			.optional()
			.meta({
				description:
					"The provider's own options to offer for editing. Generation settings are not checked against them: other keys and values in `providerOptions` are sent as they are. Absent when the provider's type does not declare any",
			}),
		supportsCompaction: z.boolean().optional().meta({
			description:
				"Whether the provider compacts the history above `compactThreshold` of the generation settings. The others, for which this is absent, ignore the threshold",
		}),
	})
	.meta({ id: "Provider" });

export const ProviderBodySchema = ProviderConfigSchema.safeExtend({
	name: z.string().min(1).optional().meta({
		description: "The display name; without it the ID is shown",
	}),
	apiKey: ApiKeySourceSchema.optional().meta({
		description:
			"Where the API key comes from: a name in secrets.json, an environment variable or a command",
	}),
}).meta({ id: "ProviderBody" });

export const SecretBodySchema = z
	.strictObject({ value: z.string().min(1) })
	.meta({ id: "SecretBody" });

const ModelInfoSchema = z.object({
	id: z.string(),
	displayName: z.string().optional(),
	// Added by hand.
	manual: z.boolean().meta({
		description: "Listed in the provider's `models` config",
	}),
	reasoningLevels: z.array(ReasoningLevelSchema).optional().meta({
		description:
			"The values of `params.reasoning` the model takes. Absent when the provider does not tell",
	}),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const ModelListSchema = z
	.object({ models: z.array(ModelInfoSchema) })
	.meta({ id: "ModelList" });

export const ChatGptStatusSchema = z
	.object({
		status: z.enum(["signed-out", "signed-in", "needs-sign-in"]).meta({
			description:
				"`needs-sign-in`: the sign-in is no longer valid (e.g. the refresh token expired)",
		}),
		email: z.string().nullable(),
		expiresAt: TimestampSchema.nullable().meta({
			description:
				"When the current access token expires (it is refreshed automatically)",
		}),
	})
	.meta({ id: "ChatGptStatus" });
export type ChatGptSignInStatus = z.infer<typeof ChatGptStatusSchema>;

export const ChatGptLoginSchema = z
	.object({
		authorizeUrl: z.string().meta({
			description: "The ChatGPT authorization page to open in the browser",
		}),
		expiresAt: TimestampSchema.meta({
			description: "When the sign-in request expires",
		}),
	})
	.meta({ id: "ChatGptLogin" });
