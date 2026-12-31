import * as z from "zod";
import {
	CompactionPartSchema,
	MessageContentSchema,
	ProviderMetadataSchema,
	SourcePartSchema,
	ToolCallPartSchema,
	ToolResultPartSchema,
} from "./content.ts";
import {
	GenerationErrorInfoSchema,
	GenerationPurposeSchema,
	GenerationUsageSchema,
} from "./generation.ts";

export const LlmPartTypeSchema = z.enum(["text", "reasoning"]);
export type LlmPartType = z.infer<typeof LlmPartTypeSchema>;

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
	// Sent before each LLM call (`call`: its number, from 0), never before the
	// URL prefetch.
	z.object({
		type: z.literal("llm-call-start"),
		call: index,
		// How many old tool results the call is given as a short text instead.
		elidedToolResults: z.number().int().nonnegative(),
	}),
	// Part indices are positions in the reply's content, across LLM calls.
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
	// A part that is not streamed (tool calls and results, sources, compactions),
	// complete. A source comes before the `delta` that closes the first marker
	// citing it, in the middle of a text part.
	z.object({
		type: z.literal("part"),
		index,
		part: z.discriminatedUnion("type", [
			ToolCallPartSchema,
			ToolResultPartSchema,
			SourcePartSchema,
			CompactionPartSchema,
		]),
	}),
	// The generation's usage so far (summed over the LLM calls).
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
