import * as z from "zod";
import { JsonValueSchema } from "./json-value.ts";
import { TimestampSchema } from "./schema-helpers.ts";

export const ProviderMetadataSchema = z.record(
	z.string(),
	z.record(z.string(), JsonValueSchema),
);
export type ProviderMetadata = z.infer<typeof ProviderMetadataSchema>;

export const TextPartSchema = z.strictObject({
	type: z.literal("text"),
	text: z.string(),
	providerMetadata: ProviderMetadataSchema.optional(),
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
	// Run by the provider within its response (a hosted tool), not by the
	// application.
	providerExecuted: z.literal(true).optional(),
});

export const ToolResultBlobSchema = z.strictObject({
	blobHash: Sha256HexSchema,
	mediaType: z.string().min(1),
});

const sourceFields = {
	sourceId: z.string().regex(/^[A-Za-z0-9_-]+$/),
	url: z.string().optional(),
	title: z.string().optional(),
	snippet: z.string().optional(),
	// The name of the site or publisher.
	attribution: z.string().optional(),
	publishedAt: TimestampSchema.optional(),
};

function hasUrlOrTitle(source: {
	url?: string | undefined;
	title?: string | undefined;
}): boolean {
	return source.url !== undefined || source.title !== undefined;
}

const urlOrTitleError = { message: "A source needs a url or a title" };

// A source that a tool result gives, with the ID to cite it by.
export const ToolResultSourceSchema = z
	.strictObject(sourceFields)
	.refine(hasUrlOrTitle, urlOrTitleError);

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
	// What the citation markers in the output and the body refer to; never sent
	// to the model.
	sources: z.array(ToolResultSourceSchema).optional(),
	// The result of a call the provider ran.
	providerExecuted: z.literal(true).optional(),
});

// A source that the citation markers of the message's text refer to by
// `sourceId` (see `findCitationMarkers`). Assistant messages only; never sent
// to the model.
export const SourcePartSchema = z
	.strictObject({ type: z.literal("source"), ...sourceFields })
	.refine(hasUrlOrTitle, urlOrTitleError);

// Where the provider replaced the history so far, which includes the parts of
// the message before this one, with a summary only it can read. Sent back to
// the provider that wrote it, in place of that history.
export const CompactionPartSchema = z.strictObject({
	type: z.literal("compaction"),
	providerMetadata: ProviderMetadataSchema,
});

export const ContentPartSchema = z.discriminatedUnion("type", [
	TextPartSchema,
	ReasoningPartSchema,
	FilePartSchema,
	ToolCallPartSchema,
	ToolResultPartSchema,
	SourcePartSchema,
	CompactionPartSchema,
]);
export type TextPart = z.infer<typeof TextPartSchema>;
export type ReasoningPart = z.infer<typeof ReasoningPartSchema>;
export type FilePart = z.infer<typeof FilePartSchema>;
export type ToolCallPart = z.infer<typeof ToolCallPartSchema>;
export type ToolResultBlob = z.infer<typeof ToolResultBlobSchema>;
export type ToolResultSource = z.infer<typeof ToolResultSourceSchema>;
export type ToolResultPart = z.infer<typeof ToolResultPartSchema>;
export type SourcePart = z.infer<typeof SourcePartSchema>;
export type CompactionPart = z.infer<typeof CompactionPartSchema>;
export type ContentPart = z.infer<typeof ContentPartSchema>;

export const MessageContentSchema = z.array(ContentPartSchema);
export type MessageContent = z.infer<typeof MessageContentSchema>;

// The largest file `POST /api/blobs` takes.
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

export const ATTACHMENT_IMAGE_MEDIA_TYPES = [
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
] as const;

export const UploadBlobBodySchema = z
	.object({
		file: z.instanceof(File).meta({
			type: "string",
			format: "binary",
			description:
				"An image (PNG, JPEG, GIF, WebP), a PDF or a text file (`text/*`, `application/json`; UTF-8), at most 20 MB. Its media type comes from its Content-Type, or from the file name's extension when that is empty or `application/octet-stream`.",
		}),
	})
	.meta({ id: "UploadBlobBody" });

export const UploadedBlobSchema = z
	.object({
		hash: Sha256HexSchema,
		mediaType: z.string().meta({
			description:
				"The media type without parameters, for the `file` part referring to the blob",
		}),
		size: z.number().int().meta({ description: "The stored size in bytes" }),
		filename: z.string().nullable(),
	})
	.meta({ id: "UploadedBlob" });
export type UploadedBlob = z.infer<typeof UploadedBlobSchema>;
