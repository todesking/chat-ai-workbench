import * as z from "zod";
import { MessageContentSchema } from "./content.ts";
import { JsonObjectSchema, JsonValueSchema } from "./json-value.ts";
import { ProjectContextSchema } from "./projects.ts";
import { orNull, TimestampSchema } from "./schema-helpers.ts";
import { GenerationSettingsSchema } from "./settings.ts";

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

// The options each enabled tool ran with, by tool name.
export const ToolOptionsSchema = z.record(z.string(), JsonObjectSchema);
export type ToolOptions = z.infer<typeof ToolOptionsSchema>;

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

// "llm": one LLM call and the tools run after it. "prefetch": the tools the
// application runs before the first LLM call (no attempts, usage, finish
// reason or raw data).
export const GENERATION_STEP_KINDS = ["llm", "prefetch"] as const;
export const GenerationStepKindSchema = z.enum(GENERATION_STEP_KINDS);
export type GenerationStepKind = z.infer<typeof GenerationStepKindSchema>;

export const GenerationStepSchema = z.strictObject({
	kind: GenerationStepKindSchema,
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

export const GenerationSchema = z
	.object({
		id: z.string(),
		conversationId: z.string(),
		purpose: GenerationPurposeSchema,
		presetId: z.string().nullable(),
		provider: z.string(),
		model: z.string(),
		settings: GenerationSettingsSchema,
		providerSnapshot: ProviderSnapshotSchema,
		inputMessageIds: z.array(z.string()),
		status: GenerationStatusSchema,
		usage: GenerationUsageSchema.nullable(),
		finishReason: z.string().nullable(),
		error: GenerationErrorInfoSchema.nullable(),
		startedAt: TimestampSchema,
		finishedAt: TimestampSchema.nullable(),
		messageId: z.string().nullable().meta({
			description:
				"The assistant message written by the generation (null for title generations)",
		}),
		previousGenerationId: z.string().nullable().meta({
			description:
				"The generation of the nearest ancestor assistant message of the reply, the one its settings were resolved from (null for the first reply and for title generations)",
		}),
		previousVersionGenerationId: z.string().nullable().meta({
			description:
				"The generation of the nearest earlier version of the reply: among the replies with the same parent, the closest one listed before it that has a generation (null for the first version of a reply and for title generations)",
		}),
		// Null while running, when the generation was cut off or its result could
		// not be saved, and for old title generations. Title generations hold the
		// output before normalization.
		output: MessageContentSchema.nullable(),
		toolOptions: ToolOptionsSchema.nullable().meta({
			description:
				"The options each enabled tool ran with: the defaults of the tool and of config.json with the settings' `tools` applied (null for generations without tools, title generations, generations that failed before resolving them and older generations)",
		}),
		projectContext: orNull(ProjectContextSchema).meta({
			description:
				"What the reply generation was given of its conversation's project (null outside projects and for title generations)",
		}),
		steps: z.array(GenerationStepSchema).meta({
			description:
				"The steps in order: one per LLM call, after the URL prefetch when there was one (empty when the generation ended before the first step)",
		}),
	})
	.meta({ id: "Generation" });

export const OUTPUT_PREVIEW_LENGTH = 200;

export const GenerationSummarySchema = z
	.object({
		id: z.string(),
		conversationId: z.string(),
		conversationTitle: z.string().nullable(),
		conversationDeleted: z.boolean().meta({
			description: "Whether the conversation is in the trash",
		}),
		purpose: GenerationPurposeSchema,
		presetId: z.string().nullable(),
		provider: z.string(),
		model: z.string(),
		status: GenerationStatusSchema,
		usage: GenerationUsageSchema.nullable(),
		finishReason: z.string().nullable(),
		error: GenerationErrorInfoSchema.nullable(),
		attemptCount: z.number().int().meta({
			description:
				"Number of request attempts (0 when it failed before the first request)",
		}),
		startedAt: TimestampSchema,
		finishedAt: TimestampSchema.nullable(),
		messageId: z.string().nullable().meta({
			description:
				"The assistant message written by the generation (null for title generations)",
		}),
		outputPreview: z
			.string()
			.nullable()
			.meta({
				description: `The text parts of the output joined, with whitespace collapsed, cut to ${OUTPUT_PREVIEW_LENGTH} characters (an ellipsis is appended when cut). Null without output text.`,
			}),
	})
	.meta({ id: "GenerationSummary" });

export const GenerationPageSchema = z
	.object({
		items: z.array(GenerationSummarySchema),
		nextCursor: z.string().nullable(),
	})
	.meta({ id: "GenerationPage" });

export const GenerationRawSchema = z
	.object({
		generationId: z.string(),
		requestBody: z.string().nullable().meta({
			description: "The request body as sent (null until recorded)",
		}),
		responseChunks: z.array(ResponseChunkSchema),
	})
	.meta({ id: "GenerationRaw" });
