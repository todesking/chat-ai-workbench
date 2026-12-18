import * as z from "zod";
import { JsonValueSchema } from "./json-value.ts";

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
	// "app": called by the application (e.g. prefetching URLs) rather than
	// by the model. Never sent to the model.
	origin: z.literal("app").optional(),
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
