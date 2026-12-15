import * as z from "zod";
import { JsonValueSchema } from "./json-value.ts";

export const GenerationPurposeSchema = z.enum(["reply", "title"]);
export type GenerationPurpose = z.infer<typeof GenerationPurposeSchema>;

export const GenerationStatusSchema = z.enum([
	"running",
	"complete",
	"error",
	"aborted",
]);
export type GenerationStatus = z.infer<typeof GenerationStatusSchema>;

export const GenerationAttemptSchema = z.strictObject({
	startedAt: z.number().int(),
	finishedAt: z.number().int().optional(),
	status: z.number().int().optional(),
	error: z.string().optional(),
});
export type GenerationAttempt = z.infer<typeof GenerationAttemptSchema>;

export const ProviderSnapshotSchema = z.strictObject({
	// The provider's display name when the generation was created.
	name: z.string().min(1).optional(),
	type: z.string().min(1),
	baseURL: z.string().optional(),
});
export type ProviderSnapshot = z.infer<typeof ProviderSnapshotSchema>;

export const InputMessageIdsSchema = z.array(z.string().min(1));

export const GenerationUsageSchema = z.strictObject({
	inputTokens: z.number().optional(),
	outputTokens: z.number().optional(),
	totalTokens: z.number().optional(),
	reasoningTokens: z.number().optional(),
	cachedInputTokens: z.number().optional(),
	cacheWriteInputTokens: z.number().optional(),
});
export type GenerationUsage = z.infer<typeof GenerationUsageSchema>;

export const ToolRunSchema = z.strictObject({
	toolCallId: z.string(),
	toolName: z.string(),
	startedAt: z.number().int(),
	finishedAt: z.number().int().optional(),
	isError: z.boolean().optional(),
});
export type ToolRun = z.infer<typeof ToolRunSchema>;

// One LLM call of a generation and the tools run after it.
export const GenerationStepSchema = z.strictObject({
	startedAt: z.number().int(),
	finishedAt: z.number().int().optional(),
	attempts: z.array(GenerationAttemptSchema),
	usage: GenerationUsageSchema.optional(),
	// The usage as the provider returned it.
	providerUsage: JsonValueSchema.optional(),
	finishReason: z.string().optional(),
	toolRuns: z.array(ToolRunSchema),
});
export type GenerationStep = z.infer<typeof GenerationStepSchema>;

// The index of a step within its generation.
export const StepIndexSchema = z.number().int().nonnegative();

export const ResponseChunkSchema = z.strictObject({
	t: z.number(),
	data: z.string(),
});
export type ResponseChunk = z.infer<typeof ResponseChunkSchema>;

// The position of a response chunk within its step.
export const ChunkSeqSchema = z.number().int().nonnegative();

export const ResponseChunksSchema = z.array(ResponseChunkSchema);

// Stored as JSON in generations.error.
export const GenerationErrorInfoSchema = z
	.object({
		code: z.string(),
		message: z.string(),
		status: z.number().int().optional(),
		details: JsonValueSchema.optional(),
	})
	.meta({ id: "GenerationError" });
export type GenerationErrorInfo = z.infer<typeof GenerationErrorInfoSchema>;
