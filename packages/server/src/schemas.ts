import {
	ApiKeySourceSchema,
	PresetSchema as CorePresetSchema,
	GenerationPurposeSchema,
	GenerationSettingsSchema,
	GenerationStatusSchema,
	GenerationStepSchema,
	GenerationUsageSchema,
	JsonValueSchema,
	MessageAsideSchema,
	MessageContentSchema,
	MessageRoleSchema,
	PresetSettingsSchema,
	ProviderConfigSchema,
	ProviderSnapshotSchema,
	ProviderTypeSchema,
	ResponseChunkSchema,
	SubmitKeySchema,
	TitleGenerationConfigSchema,
	UiConfigSchema,
} from "@caw/core";
import { z } from "@hono/zod-openapi";

// zod copies prototype methods onto instances, so schemas created in
// @caw/core before zod was extended lack `.openapi()`. Naming the recursive
// JSON schema makes the generator emit a $ref instead of recursing forever.
z.ZodType.prototype.openapi.call(JsonValueSchema, "JsonValue");

// For named schemas: the generator builds a component from its first use, so
// `.nullable()` there would make the component itself nullable.
function orNull<S extends z.ZodType>(schema: S) {
	return z.union([schema, z.null()]);
}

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
		running: z.boolean().openapi({
			description: "Whether a reply generation of the conversation is running",
		}),
		unseenResult: z.enum(["complete", "error"]).nullable().openapi({
			description:
				"The status of the newest reply generation that finished after the user last saw the conversation (aborted ones are skipped); null when there is none",
		}),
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

const SearchSegmentSchema = z
	.object({
		text: z.string(),
		match: z.boolean().openapi({
			description: "Whether the text is an occurrence of a search term",
		}),
	})
	.openapi("SearchSegment");

export const SearchHitSchema = z
	.object({
		messageId: z.string(),
		role: z.enum(["user", "assistant"]),
		createdAt: Timestamp,
		segments: z.array(SearchSegmentSchema),
		branch: z.enum(["active", "other", "aside"]).openapi({
			description:
				"`active`: on the path from the active leaf to the root; `aside`: an aside's root or below it; `other`: any other branch",
		}),
		asideSource: z
			.object({ id: z.string(), onActiveBranch: z.boolean() })
			.nullable()
			.openapi({
				description:
					"For `aside` hits, the reply quoted by the outermost aside containing the hit; otherwise null",
			}),
	})
	.openapi("SearchHit");

export const SearchItemSchema = z
	.object({
		conversation: ConversationSummarySchema,
		title: z.array(SearchSegmentSchema).nullable().openapi({
			description: "The title's segments when a term occurs in it, else null",
		}),
		hitCount: z.number().int().openapi({
			description: "The number of messages in which a term occurs",
		}),
		hits: z.array(SearchHitSchema).openapi({
			description: "The oldest three of those messages",
		}),
	})
	.openapi("SearchItem");

export const SearchPageSchema = z
	.object({
		items: z.array(SearchItemSchema),
		nextCursor: z.string().nullable(),
	})
	.openapi("SearchPage");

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
		createdAt: Timestamp,
		// Set on the root of an aside only.
		aside: MessageAsideSchema.nullable(),
		generation: orNull(MessageGenerationSchema).openapi({
			description:
				"The generation that writes the message; its `status` is the message's state (`running` while the reply is being generated). Null for messages not written by a generation, which are always complete",
		}),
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
		startedAt: Timestamp,
		finishedAt: Timestamp.nullable(),
		messageId: z.string().nullable().openapi({
			description:
				"The assistant message written by the generation (null for title generations)",
		}),
		previousGenerationId: z.string().nullable().openapi({
			description:
				"The generation of the nearest ancestor assistant message of the reply, the one its settings were resolved from (null for the first reply and for title generations)",
		}),
		// Null while running, when the generation was cut off or its result could
		// not be saved, and for old title generations. Title generations hold the
		// output before normalization.
		output: MessageContentSchema.nullable(),
		steps: z.array(GenerationStepSchema).openapi({
			description:
				"One entry per LLM call (empty when the generation ended before the first one)",
		}),
	})
	.openapi("Generation");

export const OUTPUT_PREVIEW_LENGTH = 200;

export const GenerationSummarySchema = z
	.object({
		id: z.string(),
		conversationId: z.string(),
		conversationTitle: z.string().nullable(),
		conversationDeleted: z.boolean().openapi({
			description: "Whether the conversation is in the trash",
		}),
		purpose: GenerationPurposeSchema,
		presetId: z.string().nullable(),
		provider: z.string(),
		model: z.string(),
		status: GenerationStatusSchema,
		usage: GenerationUsageSchema.nullable(),
		finishReason: z.string().nullable(),
		error: GenerationErrorSchema.nullable(),
		attemptCount: z.number().int().openapi({
			description:
				"Number of request attempts (0 when it failed before the first request)",
		}),
		startedAt: Timestamp,
		finishedAt: Timestamp.nullable(),
		messageId: z.string().nullable().openapi({
			description:
				"The assistant message written by the generation (null for title generations)",
		}),
		outputPreview: z
			.string()
			.nullable()
			.openapi({
				description: `The text parts of the output joined, with whitespace collapsed, cut to ${OUTPUT_PREVIEW_LENGTH} characters (an ellipsis is appended when cut). Null without output text.`,
			}),
	})
	.openapi("GenerationSummary");

export const GenerationPageSchema = z
	.object({
		items: z.array(GenerationSummarySchema),
		nextCursor: z.string().nullable(),
	})
	.openapi("GenerationPage");

export const GenerationInputSchema = z
	.object({
		system: z.string().nullable().openapi({
			description: "The system prompt of the settings snapshot",
		}),
		messages: z.array(MessageSchema).openapi({
			description: "The input messages in the order they were sent",
		}),
		missingMessageIds: z.array(z.string()).openapi({
			description: "Input message ids that no longer exist, in input order",
		}),
	})
	.openapi("GenerationInput");

export const GenerationRawSchema = z
	.object({
		generationId: z.string(),
		requestBody: z.string().nullable().openapi({
			description: "The request body as sent (null until recorded)",
		}),
		responseChunks: z.array(ResponseChunkSchema),
	})
	.openapi("GenerationRaw");

export const BlobHashParamSchema = z.object({
	hash: z
		.string()
		.regex(/^[0-9a-f]{64}$/, "Expected a lowercase SHA-256 hex digest")
		.openapi({ param: { name: "hash", in: "path" } }),
});

export const ToolInfoSchema = z
	.object({
		name: z.string(),
		description: z.string().openapi({
			description: "The description shown to the model",
		}),
	})
	.openapi("ToolInfo");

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

export const SettingsBaseSchema = z
	.discriminatedUnion("type", [
		z.strictObject({ type: z.literal("position") }).openapi({
			description: "The effective settings at the generation's position",
		}),
		z
			.strictObject({
				type: z.literal("generation"),
				generationId: z.string().min(1),
			})
			.openapi({
				description:
					"The settings snapshot of a generation, of any conversation",
			}),
		z
			.strictObject({
				type: z.literal("preset"),
				presetId: z.string().min(1),
			})
			.openapi({ description: "The current values of a preset" }),
	])
	.openapi("SettingsBase", {
		description:
			"What the settings start from. An unknown generation or preset fails with 400 invalid_reference",
	});

export const PostMessagesBodySchema = z
	.strictObject({
		parentId: z.string().min(1).nullable().openapi({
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
			.openapi({
				description:
					"Generates a reply with the settings of `base` (default: the position) with `patch` applied",
			}),
	})
	.openapi("PostMessagesBody");

export const PostMessagesResultSchema = z
	.object({
		messages: z.array(MessageSchema).openapi({
			description:
				"The created messages, parent first (with the reply being generated last)",
		}),
		generation: orNull(GenerationSchema).openapi({
			description:
				"The started generation (`messageId` is the reply's id); null when none was requested",
		}),
	})
	.openapi("PostMessagesResult");

export const IdParamSchema = z.object({
	id: z
		.string()
		.min(1)
		.openapi({ param: { name: "id", in: "path" } }),
});

export const GenerationStepParamSchema = IdParamSchema.extend({
	step: z.coerce
		.number()
		.int()
		.min(0)
		.openapi({
			param: { name: "step", in: "path" },
			description: "The step (LLM call) of the generation, from 0",
		}),
});

export const NameParamSchema = z.object({
	name: z
		.string()
		.min(1)
		.refine((name) => name !== "__proto__", "Reserved name")
		.openapi({ param: { name: "name", in: "path" } }),
});

export const ProviderIdParamSchema = z.object({
	id: z
		.string()
		.min(1)
		.refine((id) => id !== "__proto__", "Reserved name")
		.openapi({
			param: { name: "id", in: "path" },
			description: "The provider's ID, its key in config.json",
		}),
});

const ConfigIssueSchema = z.object({
	path: z.array(z.union([z.string(), z.number()])),
	message: z.string(),
});

export const ConfigStatusSchema = z
	.object({
		configPath: z.string(),
		error: z
			.object({
				kind: z.enum(["missing", "read", "parse", "schema"]),
				message: z.string(),
				issues: z.array(ConfigIssueSchema).optional(),
			})
			.nullable()
			.openapi({
				description:
					"Why config.json could not be loaded (the last valid configuration stays in effect); null when it is valid",
			}),
	})
	.openapi("ConfigStatus");

export const ApiKeySourceViewSchema = z
	.union([
		z.object({
			secret: z.string(),
			hasSecret: z.boolean().openapi({
				description: "Whether secrets.json holds a value for the name",
			}),
		}),
		z.object({ env: z.string() }),
		z.object({ command: z.array(z.string()) }),
	])
	.openapi("ApiKeySourceView");

export const ProviderSchema = z
	.object({
		id: z.string().openapi({
			description:
				"The key in config.json, which generations and presets refer to; it never changes",
		}),
		name: z.string().nullable().openapi({
			description: "The display name; null when the ID is shown instead",
		}),
		type: ProviderTypeSchema,
		baseURL: z.string().optional(),
		headers: z.record(z.string(), z.string()).optional(),
		apiKey: ApiKeySourceViewSchema.optional(),
		models: z.array(z.string()).optional(),
	})
	.openapi("Provider");

export const ProviderBodySchema = ProviderConfigSchema.safeExtend({
	name: z.string().min(1).optional().openapi({
		description: "The display name; without it the ID is shown",
	}),
	apiKey: ApiKeySourceSchema.optional().openapi({
		description:
			"Where the API key comes from: a name in secrets.json, an environment variable or a command",
	}),
}).openapi("ProviderBody");

export const SecretBodySchema = z
	.strictObject({ value: z.string().min(1) })
	.openapi("SecretBody");

export const ModelListSchema = z
	.object({
		models: z.array(
			z.object({
				id: z.string(),
				displayName: z.string().optional(),
				manual: z.boolean().openapi({
					description: "Listed in the provider's `models` config",
				}),
			}),
		),
	})
	.openapi("ModelList");

export const ChatGptStatusSchema = z
	.object({
		status: z.enum(["signed-out", "signed-in", "needs-sign-in"]).openapi({
			description:
				"`needs-sign-in`: the sign-in is no longer valid (e.g. the refresh token expired)",
		}),
		email: z.string().nullable(),
		expiresAt: Timestamp.nullable().openapi({
			description:
				"When the current access token expires (it is refreshed automatically)",
		}),
	})
	.openapi("ChatGptStatus");

export const ChatGptLoginSchema = z
	.object({
		authorizeUrl: z.string().openapi({
			description: "The ChatGPT authorization page to open in the browser",
		}),
		expiresAt: Timestamp.openapi({
			description: "When the sign-in request expires",
		}),
	})
	.openapi("ChatGptLogin");

export const PresetSchema = CorePresetSchema.extend({}).openapi("Preset");

export const CreatePresetBodySchema = z
	.strictObject({ name: z.string(), settings: PresetSettingsSchema })
	.openapi("CreatePresetBody");

export const UpdatePresetBodySchema = z
	.strictObject({
		name: z.string().optional(),
		settings: PresetSettingsSchema.optional().openapi({
			description: "Replaces the preset's settings as a whole",
		}),
	})
	.openapi("UpdatePresetBody");

export const AppSettingsSchema = z
	.object({
		defaultPresetId: z.string().nullable(),
		titleGeneration: TitleGenerationConfigSchema.nullable(),
		ui: z.object({ submitKey: SubmitKeySchema }).openapi({
			description: "Effective UI settings (submitKey defaults to mod+enter)",
		}),
	})
	.openapi("AppSettings");

export const AppSettingsPatchSchema = z
	.strictObject({
		defaultPresetId: z.string().min(1).nullable().optional(),
		titleGeneration: TitleGenerationConfigSchema.nullable().optional(),
		ui: UiConfigSchema.nullable().optional(),
	})
	.openapi("AppSettingsPatch", {
		description:
			"Omitted fields are left unchanged; null removes the setting (restoring the default)",
	});

export const BackupResultSchema = z
	.object({ path: z.string() })
	.openapi("BackupResult");
