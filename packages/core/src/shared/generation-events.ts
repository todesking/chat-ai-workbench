import * as z from "zod";
import {
	GenerationPurposeSchema,
	GenerationUsageSchema,
	MessageContentSchema,
	ProviderMetadataSchema,
	ToolCallPartSchema,
	ToolResultPartSchema,
} from "./json.ts";
import { JsonValueSchema } from "./json-value.ts";

export const LlmPartTypeSchema = z.enum(["text", "reasoning"]);
export type LlmPartType = z.infer<typeof LlmPartTypeSchema>;

// Stored as JSON in generations.error.
export const GenerationErrorInfoSchema = z.object({
	code: z.string(),
	message: z.string(),
	status: z.number().optional(),
	details: JsonValueSchema.optional(),
});
export type GenerationErrorInfo = z.infer<typeof GenerationErrorInfoSchema>;

const index = z.number().int().nonnegative();

export const GenerationEventDataSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("started"),
		generationId: z.string(),
		conversationId: z.string(),
		purpose: GenerationPurposeSchema,
		// The assistant message being written (null for title generations).
		messageId: z.string().nullable(),
	}),
	// Sent before each step (LLM call) of a generation with tools, including
	// the first.
	z.object({ type: z.literal("step-start"), step: index }),
	// Part indices are positions in the reply's content, across steps.
	z.object({
		type: z.literal("part-start"),
		index,
		partType: LlmPartTypeSchema,
	}),
	z.object({ type: z.literal("delta"), index, text: z.string() }),
	z.object({
		type: z.literal("part-end"),
		index,
		providerMetadata: ProviderMetadataSchema.optional(),
	}),
	// A part that is not streamed (tool calls and results), complete.
	z.object({
		type: z.literal("part"),
		index,
		part: z.discriminatedUnion("type", [
			ToolCallPartSchema,
			ToolResultPartSchema,
		]),
	}),
	// The generation's usage so far (summed over the steps).
	z.object({ type: z.literal("usage"), usage: GenerationUsageSchema }),
	z.object({
		type: z.literal("retrying"),
		attempt: z.number(),
		delayMs: z.number(),
		reason: z.string(),
	}),
	z.object({
		type: z.literal("finished"),
		finishReason: z.string().nullable(),
		usage: GenerationUsageSchema.nullable(),
		content: MessageContentSchema.nullable(),
	}),
	z.object({
		type: z.literal("error"),
		error: GenerationErrorInfoSchema,
		content: MessageContentSchema.nullable(),
	}),
	z.object({
		type: z.literal("aborted"),
		content: MessageContentSchema.nullable(),
	}),
]);
export type GenerationEventData = z.infer<typeof GenerationEventDataSchema>;

// `seq` starts at 1 and increases by one per generation. A snapshot of the
// stored final state (sent once the buffer is gone) has seq 0.
export const GenerationEventSchema = z.intersection(
	GenerationEventDataSchema,
	z.object({ seq: z.number().int().nonnegative() }),
);
export type GenerationEvent = z.infer<typeof GenerationEventSchema>;

export type GenerationEventType = GenerationEventData["type"];

export const GENERATION_EVENT_TYPES: readonly GenerationEventType[] =
	GenerationEventDataSchema.options.map((option) => option.shape.type.value);

export type TerminalEventType = "finished" | "error" | "aborted";

export function isTerminalEvent<E extends GenerationEventData>(
	event: E,
): event is Extract<E, { type: TerminalEventType }> {
	return (
		event.type === "finished" ||
		event.type === "error" ||
		event.type === "aborted"
	);
}
