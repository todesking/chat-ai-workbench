import * as z from "zod";
import { MessageContentSchema } from "./content.ts";
import {
	GenerationErrorInfoSchema,
	GenerationSchema,
	GenerationStatusSchema,
	GenerationUsageSchema,
} from "./generation.ts";
import { orNull, TimestampSchema } from "./schema-helpers.ts";
import {
	GenerationSettingsSchema,
	MergePatchSchema,
	SettingsBaseSchema,
} from "./settings.ts";

export const MessageRoleSchema = z.enum(["user", "assistant"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

// Marks the root of an aside: a user message asking about a quoted part of
// its parent assistant message, kept off the main thread.
export const MESSAGE_ASIDE_QUOTE_MAX_LENGTH = 10000;
export const MessageAsideSchema = z.strictObject({
	quote: z.string().min(1).max(MESSAGE_ASIDE_QUOTE_MAX_LENGTH),
});
export type MessageAside = z.infer<typeof MessageAsideSchema>;

export const ConversationListStateSchema = z.enum(["active", "deleted", "all"]);
export type ConversationListState = z.infer<typeof ConversationListStateSchema>;

export const ConversationSummarySchema = z
	.object({
		id: z.string(),
		title: z.string().nullable(),
		createdAt: TimestampSchema,
		updatedAt: TimestampSchema,
		deletedAt: TimestampSchema.nullable(),
		projectId: z.string().nullable().meta({
			description: "The project of the conversation (null: none)",
		}),
		running: z.boolean().meta({
			description: "Whether a reply generation of the conversation is running",
		}),
		unseenResult: z.enum(["complete", "error"]).nullable().meta({
			description:
				"The status of the newest reply generation that finished after the user last saw the conversation (aborted ones are skipped); null when there is none",
		}),
	})
	.meta({ id: "ConversationSummary" });

export const ConversationSchema = ConversationSummarySchema.extend({
	activeLeafId: z.string().nullable(),
	defaultSettings: GenerationSettingsSchema.nullable(),
}).meta({ id: "Conversation" });

export const ConversationPageSchema = z
	.object({
		items: z.array(ConversationSummarySchema),
		nextCursor: z.string().nullable(),
	})
	.meta({ id: "ConversationPage" });

export const MessageGenerationSchema = z
	.object({
		id: z.string(),
		provider: z.string(),
		model: z.string(),
		status: GenerationStatusSchema,
		usage: GenerationUsageSchema.nullable(),
		finishReason: z.string().nullable(),
		error: GenerationErrorInfoSchema.nullable(),
	})
	.meta({
		id: "MessageGeneration",
		description: "Summary of the generation that wrote an assistant message",
	});

export const MessageSchema = z
	.object({
		id: z.string(),
		conversationId: z.string(),
		parentId: z.string().nullable(),
		role: MessageRoleSchema,
		content: MessageContentSchema,
		createdAt: TimestampSchema,
		// Set on the root of an aside only.
		aside: MessageAsideSchema.nullable(),
		generation: orNull(MessageGenerationSchema).meta({
			description:
				"The generation that writes the message; its `status` is the message's state (`running` while the reply is being generated). Null for messages not written by a generation, which are always complete",
		}),
	})
	.meta({ id: "Message" });

export const ConversationDetailSchema = ConversationSchema.extend({
	messages: z.array(MessageSchema),
}).meta({ id: "ConversationDetail" });

export const CreateConversationBodySchema = z
	.strictObject({
		title: z.string().nullable().optional(),
		defaultSettings: GenerationSettingsSchema.nullable().optional(),
		projectId: z.string().min(1).nullable().optional().meta({
			description:
				"The project to put the conversation in (null: none). A project that does not exist or is in the trash fails with 400 invalid_reference",
		}),
	})
	.meta({ id: "CreateConversationBody" });

export const UpdateConversationBodySchema = z
	.strictObject({
		title: z.string().nullable().optional(),
		defaultSettings: GenerationSettingsSchema.nullable().optional(),
		activeLeafId: z.string().min(1).nullable().optional(),
		projectId: z.string().min(1).nullable().optional().meta({
			description:
				"The project to put the conversation in (null: none). A project that does not exist or is in the trash fails with 400 invalid_reference",
		}),
	})
	.meta({ id: "UpdateConversationBody" });

export const PostMessagesBodySchema = z
	.strictObject({
		parentId: z.string().min(1).nullable().meta({
			description:
				"The message the new node goes under (the user message to reply to, when only generating); null: a new root",
		}),
		message: z
			.strictObject({
				role: MessageRoleSchema,
				content: MessageContentSchema,
				aside: MessageAsideSchema.nullable().optional(),
			})
			.optional(),
		generate: z
			.strictObject({
				base: SettingsBaseSchema.optional(),
				patch: MergePatchSchema.optional(),
			})
			.optional()
			.meta({
				description:
					"Generates a reply with the settings of `base` (default: the position) with `patch` applied",
			}),
	})
	.meta({ id: "PostMessagesBody" });

export const PostMessagesResultSchema = z
	.object({
		messages: z.array(MessageSchema).meta({
			description:
				"The created messages, parent first (with the reply being generated last)",
		}),
		generation: orNull(GenerationSchema).meta({
			description:
				"The started generation (`messageId` is the reply's id); null when none was requested",
		}),
	})
	.meta({ id: "PostMessagesResult" });

// Here rather than with the generations, as it is made of messages.
export const GenerationInputSchema = z
	.object({
		system: z.string().nullable().meta({
			description: "The system prompt of the settings snapshot",
		}),
		messages: z.array(MessageSchema).meta({
			description: "The input messages in the order they were sent",
		}),
		missingMessageIds: z.array(z.string()).meta({
			description: "Input message ids that no longer exist, in input order",
		}),
	})
	.meta({ id: "GenerationInput" });
