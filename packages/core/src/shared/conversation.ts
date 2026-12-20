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

export const ConversationSourceSchema = z
	.object({
		service: z.string().min(1).meta({
			description: "The service the conversation was imported from",
		}),
		id: z.string().min(1).meta({
			description: "The conversation's ID in that service",
		}),
		updatedAt: TimestampSchema.nullable().meta({
			description:
				"When the conversation was last updated in that service, as of the import",
		}),
	})
	.meta({
		id: "ConversationSource",
		description:
			"Where an imported conversation comes from. A service and ID pair belongs to one conversation at most",
	});
export type ConversationSource = z.infer<typeof ConversationSourceSchema>;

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
		source: orNull(ConversationSourceSchema).meta({
			description:
				"Where the conversation was imported from (null: made here). Set only by `POST /api/conversations/import`",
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
		importedModel: z.string().nullable().meta({
			description:
				"The model that wrote an imported reply, as named by its source (null: not imported or unknown)",
		}),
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

export const ImportMessageSchema = z
	.strictObject({
		key: z.string().min(1).meta({
			description:
				"The message's ID within the request body, unique among its messages",
		}),
		parentKey: z.string().min(1).nullable().meta({
			description:
				"The `key` of the parent, a message listed earlier; null for a root",
		}),
		role: MessageRoleSchema,
		content: MessageContentSchema,
		aside: MessageAsideSchema.nullable().optional(),
		createdAt: TimestampSchema,
		model: z.string().min(1).nullable().optional().meta({
			description:
				"The model that wrote an assistant message, as named by the source (`importedModel`); not allowed on user messages",
		}),
	})
	.meta({ id: "ImportMessage" });
export type ImportMessage = z.infer<typeof ImportMessageSchema>;

export const ImportConversationBodySchema = z
	.strictObject({
		title: z.string().nullable(),
		projectId: z.string().min(1).nullable().optional().meta({
			description:
				"The project to put the conversation in (null: none). A project that does not exist or is in the trash fails with 400 invalid_reference",
		}),
		createdAt: TimestampSchema,
		updatedAt: TimestampSchema,
		source: ConversationSourceSchema,
		messages: z.array(ImportMessageSchema).meta({
			description: "The message tree, each parent before its children",
		}),
		activeLeafKey: z.string().min(1).nullable().meta({
			description:
				"The `key` of the end of the displayed branch, outside asides; null: the newest message outside asides with no children there",
		}),
	})
	.superRefine((body, ctx) => {
		const keys = new Set<string>();
		body.messages.forEach((message, index) => {
			if (keys.has(message.key)) {
				ctx.addIssue({
					code: "custom",
					path: ["messages", index, "key"],
					message: `Duplicate key ${message.key}`,
				});
			}
			if (message.parentKey !== null && !keys.has(message.parentKey)) {
				ctx.addIssue({
					code: "custom",
					path: ["messages", index, "parentKey"],
					message: `${message.parentKey} is not the key of an earlier message`,
				});
			}
			if (message.role === "user" && message.model != null) {
				ctx.addIssue({
					code: "custom",
					path: ["messages", index, "model"],
					message: "Only an assistant message can have a model",
				});
			}
			keys.add(message.key);
		});
		if (body.activeLeafKey !== null && !keys.has(body.activeLeafKey)) {
			ctx.addIssue({
				code: "custom",
				path: ["activeLeafKey"],
				message: `${body.activeLeafKey} is not the key of a message`,
			});
		}
	})
	.meta({ id: "ImportConversationBody" });
export type ImportConversationBody = z.infer<
	typeof ImportConversationBodySchema
>;

export const ImportConversationResultSchema = z
	.object({
		conversation: ConversationDetailSchema,
		messageIds: z.record(z.string(), z.string()).meta({
			description: "The ID of the created message for each `key` of the body",
		}),
	})
	.meta({ id: "ImportConversationResult" });
