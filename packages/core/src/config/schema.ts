import * as z from "zod";
import { PresetSettingsSchema } from "../settings.ts";

export const DEFAULT_SERVER_PORT = 8787;
export const DEFAULT_SUBMIT_KEY = "mod+enter";

export const ProviderTypeSchema = z.enum([
	"anthropic",
	"openai",
	"google",
	"openai-compatible",
	"chatgpt",
]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const ApiKeySourceSchema = z.union([
	z.strictObject({ secret: z.string().min(1) }),
	z.strictObject({ env: z.string().min(1) }),
	z.strictObject({ command: z.array(z.string()).min(1) }),
]);
export type ApiKeySource = z.infer<typeof ApiKeySourceSchema>;

// chatgpt providers connect to a fixed endpoint with the ChatGPT sign-in, so
// they take no connection settings.
const CHATGPT_FORBIDDEN_KEYS = ["baseURL", "headers", "apiKey"] as const;

export const ProviderConfigSchema = z
	.strictObject({
		type: ProviderTypeSchema,
		baseURL: z.string().optional(),
		headers: z.record(z.string(), z.string()).optional(),
		apiKey: ApiKeySourceSchema.optional(),
		models: z.array(z.string()).optional(),
	})
	.superRefine((provider, ctx) => {
		if (provider.type !== "chatgpt") return;
		for (const key of CHATGPT_FORBIDDEN_KEYS) {
			if (provider[key] !== undefined) {
				ctx.addIssue({
					code: "custom",
					message: `chatgpt providers cannot have ${key}`,
					path: [key],
				});
			}
		}
	});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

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
