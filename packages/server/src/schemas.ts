import {
	GenerationAttemptSchema,
	GenerationPurposeSchema,
	GenerationSettingsSchema,
	GenerationStatusSchema,
	GenerationUsageSchema,
	JsonValueSchema,
	MessageContentSchema,
	MessageRoleSchema,
	MessageStatusSchema,
	ProviderSnapshotSchema,
	ResponseChunkSchema,
} from "@caw/core";
import { z } from "@hono/zod-openapi";

// zod copies prototype methods onto instances, so schemas created in
// @caw/core before zod was extended lack `.openapi()`. Naming the recursive
// JSON schema makes the generator emit a $ref instead of recursing forever.
z.ZodType.prototype.openapi.call(JsonValueSchema, "JsonValue");

export const ErrorSchema = z
	.object({
		error: z.object({
			code: z.string(),
			message: z.string(),
			details: JsonValueSchema.optional(),
		}),
	})
	.openapi("Error");

export const GenerationErrorSchema = z
	.object({
		code: z.string(),
		message: z.string(),
		status: z.number().int().optional(),
		details: JsonValueSchema.optional(),
	})
	.openapi("GenerationError");

const Timestamp = z.number().int().openapi({ description: "Unix time (ms)" });

export const ConversationSummarySchema = z
	.object({
		id: z.string(),
		title: z.string().nullable(),
		createdAt: Timestamp,
		updatedAt: Timestamp,
		deletedAt: Timestamp.nullable(),
	})
	.openapi("ConversationSummary");

export const ConversationSchema = ConversationSummarySchema.extend({
	activeLeafId: z.string().nullable(),
	defaultSettings: GenerationSettingsSchema.nullable(),
}).openapi("Conversation");

export const ConversationPageSchema = z
	.object({
		items: z.array(ConversationSummarySchema),
		nextCursor: z.string().nullable(),
	})
	.openapi("ConversationPage");

export const MessageGenerationSchema = z
	.object({
		id: z.string(),
		provider: z.string(),
		model: z.string(),
		status: GenerationStatusSchema,
		usage: GenerationUsageSchema.nullable(),
		finishReason: z.string().nullable(),
		error: GenerationErrorSchema.nullable(),
	})
	.openapi("MessageGeneration", {
		description: "Summary of the generation that wrote an assistant message",
	});

export const MessageSchema = z
	.object({
		id: z.string(),
		conversationId: z.string(),
		parentId: z.string().nullable(),
		role: MessageRoleSchema,
		content: MessageContentSchema,
		status: MessageStatusSchema,
		generationId: z.string().nullable(),
		createdAt: Timestamp,
		generation: MessageGenerationSchema.nullable(),
	})
	.openapi("Message");

export const ConversationDetailSchema = ConversationSchema.extend({
	messages: z.array(MessageSchema),
}).openapi("ConversationDetail");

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
		error: GenerationErrorSchema.nullable(),
		attempts: z.array(GenerationAttemptSchema),
		startedAt: Timestamp,
		finishedAt: Timestamp.nullable(),
		messageId: z.string().nullable().openapi({
			description:
				"The assistant message written by the generation (null for title generations)",
		}),
	})
	.openapi("Generation");

export const GenerationRawSchema = z
	.object({
		generationId: z.string(),
		requestBody: z.string().nullable().openapi({
			description: "The request body as sent (null until recorded)",
		}),
		responseChunks: z.array(ResponseChunkSchema),
	})
	.openapi("GenerationRaw");

export const AbortResultSchema = z
	.object({
		aborted: z.boolean().openapi({
			description: "Whether a running generation was aborted by this request",
		}),
		generation: GenerationSchema,
	})
	.openapi("AbortResult");

export const EffectiveSettingsSchema = z
	.object({
		settings: GenerationSettingsSchema,
		source: z.discriminatedUnion("type", [
			z.object({
				type: z.literal("generation"),
				generationId: z.string(),
				messageId: z.string(),
			}),
			z.object({ type: z.literal("conversation") }),
			z.object({ type: z.literal("preset"), presetId: z.string() }),
		]),
	})
	.openapi("EffectiveSettings");

export const MergePatchSchema = z.json().openapi("MergePatch", {
	description: "A JSON Merge Patch (RFC 7386) applied to the settings",
});

export const CreateConversationBodySchema = z
	.strictObject({
		title: z.string().nullable().optional(),
		defaultSettings: GenerationSettingsSchema.nullable().optional(),
	})
	.openapi("CreateConversationBody");

export const UpdateConversationBodySchema = z
	.strictObject({
		title: z.string().nullable().optional(),
		defaultSettings: GenerationSettingsSchema.nullable().optional(),
		activeLeafId: z.string().min(1).nullable().optional(),
	})
	.openapi("UpdateConversationBody");

export const PostMessagesBodySchema = z
	.strictObject({
		parentId: z.string().min(1).nullable().optional().openapi({
			description:
				"Where the new node goes. Omitted: the active leaf; null: a new root",
		}),
		message: z
			.strictObject({ role: MessageRoleSchema, content: MessageContentSchema })
			.optional(),
		generate: z
			.strictObject({ settings: MergePatchSchema.optional() })
			.optional(),
	})
	.openapi("PostMessagesBody");

export const PostMessagesResultSchema = z
	.object({
		messages: z.array(MessageSchema),
		generation: z
			.object({ id: z.string(), assistantMessageId: z.string() })
			.optional(),
	})
	.openapi("PostMessagesResult");

export const IdParamSchema = z.object({
	id: z
		.string()
		.min(1)
		.openapi({ param: { name: "id", in: "path" } }),
});
