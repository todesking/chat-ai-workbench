import * as z from "zod";
import { ContentPartSchema } from "./content.ts";
import { JsonObjectSchema } from "./json-value.ts";

// What a generation gives the model in one LLM call, in the application's
// terms: the parts of the conversation and of the generation's own output
// are referred to, everything else is embedded as sent.

export const SystemSectionSourceSchema = z.enum([
	"settings",
	"project_instructions",
	"project_documents",
	"app",
]);
export type SystemSectionSource = z.infer<typeof SystemSectionSourceSchema>;

// One section of the system prompt, as composed.
export const SystemSectionSchema = z.strictObject({
	source: SystemSectionSourceSchema,
	text: z.string(),
});
export type SystemSection = z.infer<typeof SystemSectionSchema>;

export const ContextToolSchema = z.strictObject({
	name: z.string(),
	description: z.string(),
	// A JSON Schema for the tool's input.
	inputSchema: JsonObjectSchema,
});
export type ContextTool = z.infer<typeof ContextToolSchema>;

export const ContextToolChoiceSchema = z.enum(["auto", "none"]);
export type ContextToolChoice = z.infer<typeof ContextToolChoiceSchema>;

export const ContextPartRefSchema = z.union([
	// A part of a conversation message.
	z.strictObject({
		message: z.string(),
		part: z.number().int().nonnegative(),
	}),
	// A part of the generation's own output.
	z.strictObject({ output: z.number().int().nonnegative() }),
	// A part added by the application.
	z.strictObject({ inline: ContentPartSchema }),
]);
export type ContextPartRef = z.infer<typeof ContextPartRefSchema>;

export const ContextPartTreatmentSchema = z.discriminatedUnion("type", [
	// Sent as `placeholder` instead of the part.
	z.strictObject({ type: z.literal("elided"), placeholder: z.string() }),
	// Not sent.
	z.strictObject({ type: z.literal("omitted") }),
]);
export type ContextPartTreatment = z.infer<typeof ContextPartTreatmentSchema>;

export const ContextPartSchema = z.strictObject({
	ref: ContextPartRefSchema,
	// Unset: sent as it is.
	treatment: ContextPartTreatmentSchema.optional(),
});
export type ContextPart = z.infer<typeof ContextPartSchema>;

export const ContextMessageSchema = z.strictObject({
	role: z.enum(["user", "assistant"]),
	parts: z.array(ContextPartSchema),
});
export type ContextMessage = z.infer<typeof ContextMessageSchema>;

export const ModelContextSchema = z.strictObject({
	system: z.array(SystemSectionSchema),
	tools: z.array(ContextToolSchema),
	// Set only when there are tools.
	toolChoice: ContextToolChoiceSchema.optional(),
	messages: z.array(ContextMessageSchema),
});
export type ModelContext = z.infer<typeof ModelContextSchema>;

// A context part as the API gives it: with the part its reference resolves to.
export const ResolvedContextPartSchema = z.object({
	ref: ContextPartRefSchema,
	treatment: ContextPartTreatmentSchema.optional().meta({
		description: "How the part was sent (unset: as it is)",
	}),
	part: ContentPartSchema.nullable().meta({
		description:
			"The part the reference resolves to, whatever its treatment (null when it is not found)",
	}),
});
export type ResolvedContextPart = z.infer<typeof ResolvedContextPartSchema>;

export const ResolvedContextMessageSchema = z.object({
	role: z.enum(["user", "assistant"]),
	messageId: z.string().nullable().meta({
		description:
			"The conversation message whose parts the message refers to (null when it refers to none: the generation's own output, or parts the application added)",
	}),
	parts: z.array(ResolvedContextPartSchema),
});
export type ResolvedContextMessage = z.infer<
	typeof ResolvedContextMessageSchema
>;

export const ResolvedModelContextSchema = z
	.object({
		system: z.array(SystemSectionSchema).meta({
			description: "The sections of the system prompt, as composed",
		}),
		tools: z.array(ContextToolSchema),
		toolChoice: ContextToolChoiceSchema.optional().meta({
			description: "Set only when there are tools",
		}),
		messages: z.array(ResolvedContextMessageSchema),
	})
	.meta({
		id: "ResolvedModelContext",
		description:
			"What an LLM call gave the model, with the references to conversation messages and to the generation's output resolved",
	});
export type ResolvedModelContext = z.infer<typeof ResolvedModelContextSchema>;
