import {
	type Conversation,
	createConversation,
	getConversation,
	listConversations,
	listMessages,
	markConversationSeen,
	resolveEffectiveSettings,
	restoreConversation,
	softDeleteConversation,
	updateConversation,
	withConversationStatus,
} from "@caw/core";
import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "../errors.ts";
import {
	type AppDeps,
	conflictResponse,
	createRouter,
	errorResponses,
	shuttingDownResponse,
} from "../router.ts";
import {
	ConversationDetailSchema,
	ConversationPageSchema,
	ConversationSchema,
	CreateConversationBodySchema,
	EffectiveSettingsSchema,
	GenerationSchema,
	IdParamSchema,
	PostMessagesBodySchema,
	PostMessagesResultSchema,
	UpdateConversationBodySchema,
} from "../schemas.ts";
import {
	conversationSummaryView,
	conversationView,
	generationView,
	messageViews,
	storedGenerationView,
} from "../views.ts";

const tags = ["conversations"];

const listRoute = createRoute({
	method: "get",
	path: "/conversations",
	tags,
	summary: "List conversations (newest activity first)",
	description:
		"Conversations are ordered by `updatedAt` descending. With `deletedOnly=true`, only conversations in the trash are returned, ordered by `deletedAt` descending, and `includeDeleted` is ignored. Pass the cursor only to requests with the same `deletedOnly` value.",
	request: {
		query: z.object({
			cursor: z.string().min(1).optional(),
			limit: z.coerce.number().int().min(1).max(200).optional(),
			includeDeleted: z
				.enum(["true", "false"])
				.optional()
				.transform((v) => v === "true"),
			deletedOnly: z
				.enum(["true", "false"])
				.optional()
				.transform((v) => v === "true"),
		}),
	},
	responses: {
		200: {
			description: "A page of conversations",
			content: { "application/json": { schema: ConversationPageSchema } },
		},
		...errorResponses,
	},
});

const createConversationRoute = createRoute({
	method: "post",
	path: "/conversations",
	tags,
	summary: "Create a conversation",
	request: {
		body: {
			content: {
				"application/json": { schema: CreateConversationBodySchema },
			},
		},
	},
	responses: {
		201: {
			description: "The created conversation",
			content: { "application/json": { schema: ConversationSchema } },
		},
		...errorResponses,
	},
});

const getRoute = createRoute({
	method: "get",
	path: "/conversations/{id}",
	tags,
	summary: "Get a conversation with all of its messages",
	description:
		"Messages are a flat list with parentId; clients build the tree themselves.",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The conversation and its messages",
			content: { "application/json": { schema: ConversationDetailSchema } },
		},
		...errorResponses,
	},
});

const updateRoute = createRoute({
	method: "patch",
	path: "/conversations/{id}",
	tags,
	summary: "Update the title, default settings or active leaf",
	request: {
		params: IdParamSchema,
		body: {
			content: {
				"application/json": { schema: UpdateConversationBodySchema },
			},
			required: true,
		},
	},
	responses: {
		200: {
			description: "The updated conversation",
			content: { "application/json": { schema: ConversationSchema } },
		},
		...errorResponses,
	},
});

const deleteRoute = createRoute({
	method: "delete",
	path: "/conversations/{id}",
	tags,
	summary: "Soft-delete a conversation",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The deleted conversation",
			content: { "application/json": { schema: ConversationSchema } },
		},
		...errorResponses,
	},
});

const restoreRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/restore",
	tags,
	summary: "Restore a soft-deleted conversation",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The restored conversation",
			content: { "application/json": { schema: ConversationSchema } },
		},
		...errorResponses,
	},
});

const seenRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/seen",
	tags,
	summary: "Record that the user saw the conversation",
	description:
		"Sets the time the conversation was last seen, which decides `unseenResult` in the list, without changing `updatedAt`. Posting messages records it too. Fails with 404 for a missing or deleted conversation.",
	request: { params: IdParamSchema },
	responses: {
		204: { description: "Recorded" },
		...errorResponses,
	},
});

const postMessagesRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/messages",
	tags,
	summary: "Add a node and/or generate a reply",
	description:
		"Send (user message + generate), edit (user message + generate under the original's parent), regenerate (generate under a user message), or add a message without generating. The generation is returned as `GET /api/generations/{id}` returns it, with the reply's id in `messageId`. A generation must follow a user message. Nothing can be added under a reply that is still being generated (409 parent_streaming). A user message with `aside` starts an aside under an assistant message (400 invalid_aside otherwise); nothing added inside an aside changes the active leaf, and replies there start no title generation.",
	request: {
		params: IdParamSchema,
		body: {
			content: { "application/json": { schema: PostMessagesBodySchema } },
			required: true,
		},
	},
	responses: {
		201: {
			description:
				"The created messages (including the reply being generated) and the started generation (null when none was requested)",
			content: { "application/json": { schema: PostMessagesResultSchema } },
		},
		...errorResponses,
		...conflictResponse,
		...shuttingDownResponse,
	},
});

const effectiveSettingsRoute = createRoute({
	method: "get",
	path: "/conversations/{id}/effective-settings",
	tags,
	summary: "The resolved settings for the next generation at a position",
	request: {
		params: IdParamSchema,
		query: z.object({
			parentId: z.string().optional().openapi({
				description:
					"The node the generation would follow. Omitted: the active leaf; empty: the root position",
			}),
		}),
	},
	responses: {
		200: {
			description: "The effective settings and where they come from",
			content: { "application/json": { schema: EffectiveSettingsSchema } },
		},
		...errorResponses,
		...conflictResponse,
	},
});

const regenerateTitleRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/title-generations",
	tags,
	summary: "Regenerate the title",
	description:
		"Starts a title generation from the displayed branch (the path to the active leaf). Its result replaces the current title unless the title changes before it finishes; follow it with `GET /api/generations/{id}/events`. Fails with 400 empty_conversation for a conversation without messages, 409 parent_streaming while the active leaf is being generated and 409 title_generation_running while a title generation of the conversation runs.",
	request: { params: IdParamSchema },
	responses: {
		202: {
			description: "The started title generation",
			content: { "application/json": { schema: GenerationSchema } },
		},
		...errorResponses,
		...conflictResponse,
		...shuttingDownResponse,
	},
});

function requireConversation<T>(value: T | undefined, id: string): T {
	if (value === undefined) throw notFound(`conversation ${id} not found`);
	return value;
}

export function conversationRoutes(deps: AppDeps) {
	const { db, config, runner } = deps;
	const view = (row: Conversation) =>
		conversationView(withConversationStatus(db, row));
	return createRouter()
		.openapi(listRoute, (c) => {
			const { cursor, limit, includeDeleted, deletedOnly } =
				c.req.valid("query");
			const page = listConversations(db, {
				cursor,
				limit,
				includeDeleted,
				deletedOnly,
			});
			return c.json(
				{
					items: page.items.map(conversationSummaryView),
					nextCursor: page.nextCursor ?? null,
				},
				200,
			);
		})
		.openapi(createConversationRoute, (c) => {
			const body = c.req.valid("json");
			const conversation = createConversation(db, {
				title: body.title,
				defaultSettings: body.defaultSettings,
			});
			return c.json(view(conversation), 201);
		})
		.openapi(getRoute, (c) => {
			const { id } = c.req.valid("param");
			const conversation = requireConversation(getConversation(db, id), id);
			return c.json(
				{
					...view(conversation),
					messages: messageViews(db, listMessages(db, id)),
				},
				200,
			);
		})
		.openapi(updateRoute, (c) => {
			const { id } = c.req.valid("param");
			const conversation = requireConversation(
				updateConversation(db, id, c.req.valid("json")),
				id,
			);
			return c.json(view(conversation), 200);
		})
		.openapi(deleteRoute, (c) => {
			const { id } = c.req.valid("param");
			const conversation = requireConversation(
				softDeleteConversation(db, id),
				id,
			);
			return c.json(view(conversation), 200);
		})
		.openapi(restoreRoute, (c) => {
			const { id } = c.req.valid("param");
			const conversation = requireConversation(restoreConversation(db, id), id);
			return c.json(view(conversation), 200);
		})
		.openapi(seenRoute, (c) => {
			const { id } = c.req.valid("param");
			if (!markConversationSeen(db, id)) {
				throw notFound(`conversation ${id} not found`);
			}
			return c.body(null, 204);
		})
		.openapi(postMessagesRoute, (c) => {
			const { id } = c.req.valid("param");
			const body = c.req.valid("json");
			const result = runner.postMessages({
				conversationId: id,
				...(body.parentId === undefined ? {} : { parentId: body.parentId }),
				...(body.message === undefined ? {} : { message: body.message }),
				...(body.generate === undefined ? {} : { generate: body.generate }),
			});
			return c.json(
				{
					messages: messageViews(db, result.messages),
					generation:
						result.generation === undefined
							? null
							: storedGenerationView(db, result.generation.id),
				},
				201,
			);
		})
		.openapi(regenerateTitleRoute, (c) => {
			const { id } = c.req.valid("param");
			const generation = runner.regenerateTitle(id);
			return c.json(generationView(db, generation), 202);
		})
		.openapi(effectiveSettingsRoute, (c) => {
			const { id } = c.req.valid("param");
			const { parentId } = c.req.valid("query");
			const conversation = requireConversation(getConversation(db, id), id);
			const position =
				parentId === undefined
					? conversation.activeLeafId
					: parentId === ""
						? null
						: parentId;
			return c.json(
				resolveEffectiveSettings(
					{ db, config: config.getConfig() },
					id,
					position,
				),
				200,
			);
		});
}
