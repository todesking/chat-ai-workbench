import * as z from "zod";
import { type JsonObject, JsonObjectSchema } from "./json-value.ts";
import { createMergePatch, jsonEquals } from "./merge-patch.ts";
import { ApiKeySourceSchema, ProviderConfigSchema } from "./providers.ts";
import { type GenerationSettings, PresetSettingsSchema } from "./settings.ts";

export const DEFAULT_SERVER_PORT = 8787;
export const DEFAULT_SUBMIT_KEY = "mod+enter";

export const PresetSchema = z.strictObject({
	id: z.string().min(1),
	name: z.string(),
	settings: PresetSettingsSchema,
});
export type Preset = z.infer<typeof PresetSchema>;

export function findPreset(
	presets: readonly Preset[],
	id: string,
): Preset | undefined {
	return presets.find((p) => p.id === id);
}

export function presetToSettings(preset: Preset): GenerationSettings {
	return { ...structuredClone(preset.settings), presetId: preset.id };
}

// A merge patch that turns `current` into the preset's settings (with its
// presetId), writing every preset value so it can be sent as is.
export function createPresetPatch(
	current: GenerationSettings,
	preset: Preset,
): JsonObject {
	const patch = createMergePatch(current, presetToSettings(preset), {
		includeUnchanged: true,
	});
	return JsonObjectSchema.parse(patch);
}

export type PresetStatus =
	| { kind: "none" }
	| { kind: "deleted"; presetId: string }
	| { kind: "unmodified"; preset: Preset }
	| { kind: "modified"; preset: Preset };

// Whether the settings still match the preset they were copied from.
export function getPresetStatus(
	settings: GenerationSettings,
	presets: readonly Preset[],
): PresetStatus {
	const { presetId, ...values } = settings;
	if (presetId === undefined) return { kind: "none" };
	const preset = findPreset(presets, presetId);
	if (preset === undefined) return { kind: "deleted", presetId };
	return jsonEquals(values, preset.settings)
		? { kind: "unmodified", preset }
		: { kind: "modified", preset };
}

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
	options: JsonObjectSchema.optional().meta({
		description:
			"Default options of the tool, which `tools.<name>` in generation settings overrides as a JSON Merge Patch",
	}),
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

// The API's view of a preset (the config.json schema has no `id`, as
// z.toJSONSchema would move a schema with one into `$defs`).
export const PresetViewSchema = PresetSchema.extend({}).meta({ id: "Preset" });

export const CreatePresetBodySchema = z
	.strictObject({ name: z.string(), settings: PresetSettingsSchema })
	.meta({ id: "CreatePresetBody" });

export const UpdatePresetBodySchema = z
	.strictObject({
		name: z.string().optional(),
		settings: PresetSettingsSchema.optional().meta({
			description: "Replaces the preset's settings as a whole",
		}),
	})
	.meta({ id: "UpdatePresetBody" });

const ConfigIssueSchema = z.object({
	path: z.array(z.union([z.string(), z.number()])),
	message: z.string(),
});
export type ConfigIssue = z.infer<typeof ConfigIssueSchema>;

const ConfigLoadErrorSchema = z.object({
	kind: z.enum(["missing", "read", "parse", "schema"]),
	message: z.string(),
	issues: z.array(ConfigIssueSchema).optional(),
});
export type ConfigLoadError = z.infer<typeof ConfigLoadErrorSchema>;

export const ConfigStatusSchema = z
	.object({
		configPath: z.string(),
		error: ConfigLoadErrorSchema.nullable().meta({
			description:
				"Why config.json could not be loaded (the last valid configuration stays in effect); null when it is valid",
		}),
	})
	.meta({ id: "ConfigStatus" });

export const AppSettingsSchema = z
	.object({
		defaultPresetId: z.string().nullable(),
		titleGeneration: TitleGenerationConfigSchema.nullable(),
		ui: z.object({ submitKey: SubmitKeySchema }).meta({
			description: "Effective UI settings (submitKey defaults to mod+enter)",
		}),
	})
	.meta({ id: "AppSettings" });

export const AppSettingsPatchSchema = z
	.strictObject({
		defaultPresetId: z.string().min(1).nullable().optional(),
		titleGeneration: TitleGenerationConfigSchema.nullable().optional(),
		ui: UiConfigSchema.nullable().optional(),
	})
	.meta({
		id: "AppSettingsPatch",
		description:
			"Omitted fields are left unchanged; null removes the setting (restoring the default)",
	});
export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>;

export const BackupResultSchema = z
	.object({ path: z.string() })
	.meta({ id: "BackupResult" });

export function configJsonSchema(): Record<string, unknown> {
	return z.toJSONSchema(ConfigSchema, { io: "input", target: "draft-7" });
}
