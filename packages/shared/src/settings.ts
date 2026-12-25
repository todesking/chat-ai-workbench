import * as z from "zod";
import {
	JsonObjectSchema,
	type JsonValue,
	JsonValueSchema,
} from "./json-value.ts";
import { applyMergePatch } from "./merge-patch.ts";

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

export const DEFAULT_PREFETCH_MAX_URLS = 3;

// Fetching the URLs of the user message with web_fetch before the first LLM
// call of a reply.
export const PrefetchUrlsSchema = z.strictObject({
	// "fail": end the generation with `prefetch_failed` when a fetch fails;
	// "continue": give the model the error results.
	onError: z.enum(["fail", "continue"]),
	maxUrls: z.number().int().positive().optional(),
});
export type PrefetchUrls = z.infer<typeof PrefetchUrlsSchema>;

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
	// The number of LLM calls of a reply.
	maxSteps: z.number().int().positive().optional(),
	// The input tokens above which the provider compacts the history. Ignored
	// by the providers that cannot (see `supportsCompaction`).
	compactThreshold: z.number().int().positive().optional(),
	// The estimated input tokens above which the application sends a short text
	// instead of old tool results. Works with every provider.
	elideToolResultsThreshold: z.number().int().positive().optional(),
	prefetchUrls: PrefetchUrlsSchema.optional(),
});
export type GenerationSettings = z.infer<typeof GenerationSettingsSchema>;

export const PresetSettingsSchema = GenerationSettingsSchema.omit({
	presetId: true,
});
export type PresetSettings = z.infer<typeof PresetSettingsSchema>;

export const EffectiveSettingsSchema = z
	.object({
		settings: GenerationSettingsSchema,
		source: z.discriminatedUnion("type", [
			z.object({
				type: z.literal("generation"),
				generationId: z.string(),
				messageId: z.string(),
			}),
			z.object({ type: z.literal("conversation") }),
			z.object({ type: z.literal("preset"), presetId: z.string() }),
		]),
	})
	.meta({ id: "EffectiveSettings" });
export type EffectiveSettings = z.infer<typeof EffectiveSettingsSchema>;
export type EffectiveSettingsSource = EffectiveSettings["source"];

// Built like z.json(), whose inner references are to an unnamed copy: naming
// that copy with `.meta({ id })` makes the OpenAPI generator recurse forever.
export const MergePatchSchema: z.ZodType<JsonValue> = z
	.lazy(() =>
		z.union([
			z.string(),
			z.number(),
			z.boolean(),
			z.null(),
			z.array(MergePatchSchema),
			z.record(z.string(), MergePatchSchema),
		]),
	)
	.meta({
		id: "MergePatch",
		description: "A JSON Merge Patch (RFC 7386) applied to the settings",
	});

export const SettingsBaseSchema = z
	.discriminatedUnion("type", [
		z.strictObject({ type: z.literal("position") }).meta({
			description: "The effective settings at the generation's position",
		}),
		z
			.strictObject({
				type: z.literal("generation"),
				generationId: z.string().min(1),
			})
			.meta({
				description:
					"The settings snapshot of a generation, of any conversation",
			}),
		z
			.strictObject({
				type: z.literal("preset"),
				presetId: z.string().min(1),
			})
			.meta({ description: "The current values of a preset" }),
	])
	.meta({
		id: "SettingsBase",
		description:
			"What the settings start from. An unknown generation or preset fails with 400 invalid_reference",
	});
export type SettingsBase = z.infer<typeof SettingsBaseSchema>;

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

// Applies the requested changes (a JSON Merge Patch) to the settings and
// validates the result.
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
