import * as z from "zod";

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

export const GenerationParamsSchema = z.strictObject({
	temperature: z.number().optional(),
	topP: z.number().optional(),
	topK: z.number().int().optional(),
	maxOutputTokens: z.number().int().positive().optional(),
	stopSequences: z.array(z.string()).optional(),
	seed: z.number().int().optional(),
	presencePenalty: z.number().optional(),
	frequencyPenalty: z.number().optional(),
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
});
export type GenerationSettings = z.infer<typeof GenerationSettingsSchema>;

export const PresetSettingsSchema = GenerationSettingsSchema.omit({
	presetId: true,
});
export type PresetSettings = z.infer<typeof PresetSettingsSchema>;

export * from "./merge-patch.ts";
