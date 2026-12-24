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

export const GenerationLlmCallSchema = z.object({
	call: z.number().int().meta({
		description: "The number of the call in the generation, from 0",
	}),
	startedAt: TimestampSchema,
	finishedAt: TimestampSchema.nullable(),
	attempts: z.array(GenerationAttemptSchema).meta({
		description: "The HTTP requests of the call, retries included",
	}),
	usage: GenerationUsageSchema.nullable(),
	providerUsage: JsonValueSchema.optional().meta({
		description: "The usage as the provider returned it",
	}),
	finishReason: z.string().nullable(),
	outputStart: z.number().int().meta({
		description:
			"The position in the generation's output of the first part the call wrote",
	}),
	outputEnd: z.number().int().nullable().meta({
		description:
			"The position in the generation's output after the last part the call wrote (null until the call ends)",
	}),
});
export type GenerationLlmCall = z.infer<typeof GenerationLlmCallSchema>;

export const GenerationToolRunSchema = z.object({
	call: z.number().int().nullable().meta({
		description:
			"The LLM call that asked for the tool (null for the tools the application ran, the URL prefetch)",
	}),
	toolCallId: z.string(),
	toolName: z.string(),
	callPart: z.number().int().meta({
		description:
			"The position of the tool-call part in the generation's output",
	}),
	resultPart: z.number().int().nullable().meta({
		description:
			"The position of the tool-result part in the generation's output (null until the result is added)",
	}),
	startedAt: TimestampSchema,
	finishedAt: TimestampSchema.nullable(),
	isError: z.boolean().nullable().meta({
		description: "Whether the tool failed (null until it finishes)",
	}),
});
export type GenerationToolRun = z.infer<typeof GenerationToolRunSchema>;

export const ResponseChunkSchema = z.strictObject({
	t: z.number(),
	data: z.string(),
});
export type ResponseChunk = z.infer<typeof ResponseChunkSchema>;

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
		llmCalls: z.array(GenerationLlmCallSchema).meta({
			description:
				"The LLM calls in order (empty when the generation ended before the first one)",
		}),
		toolRuns: z.array(GenerationToolRunSchema).meta({
			description:
				"The tool runs in the order they started: those of the URL prefetch (`call` null) before those the LLM calls asked for",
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

export const LlmCallRawSchema = z
	.object({
		generationId: z.string(),
		call: z.number().int(),
		requestBody: z.string().nullable().meta({
			description: "The request body as sent (null until recorded)",
		}),
		attempts: z
			.array(
				z.object({
					startedAt: TimestampSchema,
					responseChunks: z.array(ResponseChunkSchema).meta({
						description:
							"The response chunks of the attempt, `t` in ms from the attempt's start",
					}),
				}),
			)
			.meta({ description: "The call's attempts in order" }),
	})
	.meta({ id: "LlmCallRaw" });
