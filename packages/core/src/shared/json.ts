import * as z from "zod";
import { JsonValueSchema } from "../settings.ts";

export const ProviderMetadataSchema = z.record(
	z.string(),
	z.record(z.string(), JsonValueSchema),
);
export type ProviderMetadata = z.infer<typeof ProviderMetadataSchema>;

export const TextPartSchema = z.strictObject({
	type: z.literal("text"),
	text: z.string(),
});

export const ReasoningPartSchema = z.strictObject({
	type: z.literal("reasoning"),
	text: z.string(),
	providerMetadata: ProviderMetadataSchema.optional(),
});

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const FilePartSchema = z.strictObject({
	type: z.literal("file"),
	blobHash: Sha256HexSchema,
	mediaType: z.string().min(1),
	filename: z.string().optional(),
});

export const ToolCallPartSchema = z.strictObject({
	type: z.literal("tool-call"),
	toolCallId: z.string().min(1),
	toolName: z.string().min(1),
	input: JsonValueSchema,
	providerMetadata: ProviderMetadataSchema.optional(),
});

export const ToolResultBlobSchema = z.strictObject({
	blobHash: Sha256HexSchema,
	mediaType: z.string().min(1),
});

export const ToolResultPartSchema = z.strictObject({
	type: z.literal("tool-result"),
	toolCallId: z.string().min(1),
	toolName: z.string().min(1),
	isError: z.boolean(),
	output: JsonValueSchema,
	// The text sent to the model along with the output.
	body: ToolResultBlobSchema.optional(),
	// Kept for the record only; never sent to the model.
	raw: ToolResultBlobSchema.optional(),
});

export const ContentPartSchema = z.discriminatedUnion("type", [
	TextPartSchema,
	ReasoningPartSchema,
	FilePartSchema,
	ToolCallPartSchema,
	ToolResultPartSchema,
]);
export type TextPart = z.infer<typeof TextPartSchema>;
export type ReasoningPart = z.infer<typeof ReasoningPartSchema>;
export type FilePart = z.infer<typeof FilePartSchema>;
export type ToolCallPart = z.infer<typeof ToolCallPartSchema>;
export type ToolResultBlob = z.infer<typeof ToolResultBlobSchema>;
export type ToolResultPart = z.infer<typeof ToolResultPartSchema>;
export type ContentPart = z.infer<typeof ContentPartSchema>;

export const MessageContentSchema = z.array(ContentPartSchema);
export type MessageContent = z.infer<typeof MessageContentSchema>;

export const MessageRoleSchema = z.enum(["user", "assistant"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageStatusSchema = z.enum([
	"streaming",
	"complete",
	"error",
	"aborted",
]);
export type MessageStatus = z.infer<typeof MessageStatusSchema>;

// Marks the root of an aside: a user message asking about a quoted part of
// its parent assistant message, kept off the main thread.
export const MESSAGE_ASIDE_QUOTE_MAX_LENGTH = 10000;
export const MessageAsideSchema = z.strictObject({
	quote: z.string().min(1).max(MESSAGE_ASIDE_QUOTE_MAX_LENGTH),
});
export type MessageAside = z.infer<typeof MessageAsideSchema>;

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

export const GenerationAttemptsSchema = z.array(GenerationAttemptSchema);

export const ProviderSnapshotSchema = z.strictObject({
	type: z.string().min(1),
	baseURL: z.string().optional(),
});
export type ProviderSnapshot = z.infer<typeof ProviderSnapshotSchema>;

export const InputMessageIdsSchema = z.array(z.string().min(1));

export const GenerationUsageSchema = z.looseObject({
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
	attempts: GenerationAttemptsSchema,
	usage: GenerationUsageSchema.optional(),
	finishReason: z.string().optional(),
	toolRuns: z.array(ToolRunSchema),
});
export type GenerationStep = z.infer<typeof GenerationStepSchema>;

export const GenerationStepsSchema = z.array(GenerationStepSchema);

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
