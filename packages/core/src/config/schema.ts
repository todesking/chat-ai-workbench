import * as z from "zod";
import {
	CONNECTION_FIELDS,
	hasConnectionFields,
	ProviderTypeSchema,
} from "../shared/providers.ts";
import { PresetSettingsSchema } from "../shared/settings.ts";

export const DEFAULT_SERVER_PORT = 8787;
export const DEFAULT_SUBMIT_KEY = "mod+enter";

export { type ProviderType, ProviderTypeSchema } from "../shared/providers.ts";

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

export const PresetSchema = z.strictObject({
	id: z.string().min(1),
	name: z.string(),
	settings: PresetSettingsSchema,
});
export type Preset = z.infer<typeof PresetSchema>;

export const SubmitKeySchema = z.enum(["mod+enter", "enter"]);
export type SubmitKey = z.infer<typeof SubmitKeySchema>;

export const UiConfigSchema = z.strictObject({
	submitKey: SubmitKeySchema.optional(),
});
export type UiConfig = z.infer<typeof UiConfigSchema>;

export const TitleGenerationConfigSchema = z.strictObject({
	presetId: z.string().optional(),
});
export type TitleGenerationConfig = z.infer<typeof TitleGenerationConfigSchema>;

// Settings of a tool that stay out of generation settings, such as the
// tool's API key. Tool names are not checked against the registry.
export const ToolConfigSchema = z.strictObject({
	apiKey: ApiKeySourceSchema.optional(),
});
export type ToolConfig = z.infer<typeof ToolConfigSchema>;

export const ConfigSchema = z
	.strictObject({
		$schema: z.string().optional(),
		server: z
			.strictObject({
				port: z.number().int().min(1).max(65535).optional(),
			})
			.optional(),
		ui: UiConfigSchema.optional(),
		providers: z.record(z.string().min(1), ProviderConfigSchema),
		presets: z.array(PresetSchema),
		defaultPresetId: z.string().optional(),
		titleGeneration: TitleGenerationConfigSchema.optional(),
		tools: z.record(z.string().min(1), ToolConfigSchema).optional(),
	})
	.superRefine((config, ctx) => {
		const seen = new Set<string>();
		config.presets.forEach((preset, index) => {
			if (seen.has(preset.id)) {
				ctx.addIssue({
					code: "custom",
					message: `Duplicate preset id: ${preset.id}`,
					path: ["presets", index, "id"],
				});
			}
			seen.add(preset.id);
		});
	});
export type Config = z.infer<typeof ConfigSchema>;

export function createDefaultConfig(schemaRef?: string): Config {
	return {
		...(schemaRef === undefined ? {} : { $schema: schemaRef }),
		providers: {},
		presets: [],
	};
}

export function serverPort(config: Config): number {
	return config.server?.port ?? DEFAULT_SERVER_PORT;
}

export function submitKey(config: Config): SubmitKey {
	return config.ui?.submitKey ?? DEFAULT_SUBMIT_KEY;
}

export function configJsonSchema(): Record<string, unknown> {
	return z.toJSONSchema(ConfigSchema, { io: "input", target: "draft-7" });
}
