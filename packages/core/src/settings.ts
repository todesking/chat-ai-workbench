import * as z from "zod";
import type { Preset } from "./config/schema.ts";
import {
	applyMergePatch,
	createMergePatch,
	jsonEquals,
} from "./merge-patch.ts";

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.json();
export const JsonObjectSchema: z.ZodType<JsonObject> = z.record(
	z.string(),
	JsonValueSchema,
);

// Mirrors the AI SDK's `reasoning` call option (checked by a type test in
// the llm directory, as this module must not import the SDK).
export const REASONING_LEVELS = [
	"provider-default",
	"none",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;
export const ReasoningLevelSchema = z.enum(REASONING_LEVELS);
export type ReasoningLevel = z.infer<typeof ReasoningLevelSchema>;

export const GenerationParamsSchema = z.strictObject({
	temperature: z.number().optional(),
	topP: z.number().optional(),
	topK: z.number().int().optional(),
	maxOutputTokens: z.number().int().positive().optional(),
	stopSequences: z.array(z.string()).optional(),
	seed: z.number().int().optional(),
	presencePenalty: z.number().optional(),
	frequencyPenalty: z.number().optional(),
	reasoning: ReasoningLevelSchema.optional(),
});
export type GenerationParams = z.infer<typeof GenerationParamsSchema>;

export const GenerationSettingsSchema = z.strictObject({
	provider: z.string().min(1),
	model: z.string().min(1),
	presetId: z.string().optional(),
	system: z.string().optional(),
	params: GenerationParamsSchema.optional(),
	providerOptions: z
		.record(z.string(), z.record(z.string(), JsonValueSchema))
		.optional(),
	extraBody: JsonObjectSchema.optional(),
	// Keyed by tool name; the value holds the tool's options.
	tools: z.record(z.string().min(1), JsonObjectSchema).optional(),
	maxSteps: z.number().int().positive().optional(),
});
export type GenerationSettings = z.infer<typeof GenerationSettingsSchema>;

export const PresetSettingsSchema = GenerationSettingsSchema.omit({
	presetId: true,
});
export type PresetSettings = z.infer<typeof PresetSettingsSchema>;
export type { Preset };

export type SettingsErrorCode = "settings_not_configured" | "invalid_settings";

export type SettingsIssue = { path: (string | number)[]; message: string };

export class SettingsError extends Error {
	override name = "SettingsError";
	readonly code: SettingsErrorCode;
	readonly issues: SettingsIssue[] | undefined;

	constructor(
		code: SettingsErrorCode,
		message: string,
		issues?: SettingsIssue[],
	) {
		super(message);
		this.code = code;
		this.issues = issues;
	}
}

// Applies the requested changes (a JSON Merge Patch) to the effective
// settings and validates the result.
export function applySettingsChanges(
	base: GenerationSettings,
	changes: JsonValue | undefined,
): GenerationSettings {
	const merged = changes === undefined ? base : applyMergePatch(base, changes);
	const result = GenerationSettingsSchema.safeParse(merged);
	if (result.success) return result.data;
	const issues = zodIssues(result.error);
	throw new SettingsError(
		"invalid_settings",
		`Invalid generation settings: ${formatIssues(issues)}`,
		issues,
	);
}

export function zodIssues(error: z.ZodError): SettingsIssue[] {
	return error.issues.map((issue) => ({
		path: issue.path.filter((p): p is string | number => typeof p !== "symbol"),
		message: issue.message,
	}));
}

export function formatIssues(issues: SettingsIssue[]): string {
	return issues
		.map((issue) =>
			issue.path.length === 0
				? issue.message
				: `${issue.path.join(".")}: ${issue.message}`,
		)
		.join("; ");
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
	const preset = presets.find((p) => p.id === presetId);
	if (preset === undefined) return { kind: "deleted", presetId };
	return jsonEquals(values, preset.settings)
		? { kind: "unmodified", preset }
		: { kind: "modified", preset };
}

export * from "./merge-patch.ts";
