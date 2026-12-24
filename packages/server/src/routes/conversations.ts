import {
	type Conversation,
	createConversation,
	getConversation,
	importConversation,
	listConversations,
	listMessages,
	markConversationSeen,
	resolveEffectiveSettings,
	restoreConversation,
	softDeleteConversation,
	updateConversation,
	withConversationStatus,
} from "@caw/core";
import {
	ConversationDetailSchema,
	ConversationListStateSchema,
	ConversationPageSchema,
	ConversationSchema,
	CreateConversationBodySchema,
	EffectiveSettingsSchema,
	GenerationSchema,
	ImportConversationBodySchema,
	ImportConversationResultSchema,
	PostMessagesBodySchema,
	PostMessagesResultSchema,
	UpdateConversationBodySchema,
} from "@caw/shared";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { ApiError, notFound } from "../errors.ts";
import { IdParamSchema } from "../params.ts";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
} from "../router.ts";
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
		"Conversations are ordered by `updatedAt` descending. `state` chooses the conversations out of the trash (`active`), those in it (`deleted`, ordered by `deletedAt` descending instead) or both (`all`). `projectId` keeps only the conversations of a project (none for a project that does not exist); without it or `sourceService`, the conversations of projects in the trash are left out. `sourceService` keeps only the conversations imported from that service, and `sourceId` (only with `sourceService`) the one with that ID there; with `state=all` they find every conversation that blocks importing from that source. A cursor is valid only with the `state`, `projectId`, `sourceService` and `sourceId` it was returned for (otherwise 400 `invalid_cursor`); `limit` may change.",
	request: {
		query: z
			.object({
				cursor: z.string().min(1).optional(),
				limit: z.coerce.number().int().min(1).max(200).optional(),
				state: ConversationListStateSchema.default("active"),
				projectId: z.string().min(1).optional().openapi({
					description: "Only the conversations of this project",
				}),
				sourceService: z.string().min(1).optional().openapi({
					description:
						"Only the conversations imported from this service (`source.service`)",
				}),
				sourceId: z.string().min(1).optional().openapi({
					description:
						"Only the conversation with this ID in `sourceService` (`source.id`); requires `sourceService`",
				}),
			})
			.refine(
				(query) =>
					query.sourceId === undefined || query.sourceService !== undefined,
				{ message: "sourceId requires sourceService", path: ["sourceId"] },
			),
	},
	responses: {
		200: {
			description: "A page of conversations",
			content: { "application/json": { schema: ConversationPageSchema } },
		},
		...errorResponses({ 400: ["invalid_cursor"] }),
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
		...errorResponses(BODY_ERRORS, { 400: ["invalid_reference"] }),
	},
});

// Room for long conversations; the files they refer to are uploaded apart.
export const IMPORT_MAX_BYTES = 64 * 1024 * 1024;

const importRoute = createRoute({
	method: "post",
	path: "/conversations/import",
	tags,
	summary: "Import a conversation with its message tree",
	description:
		"Creates a conversation made elsewhere with all of its messages in one transaction, creating nothing when any check fails. The conversation gets the given `createdAt` and `updatedAt`, is recorded as seen now and keeps `source`; each message gets its `createdAt` (siblings are ordered by it, then by their order in the body) and assistant messages the `model` as `importedModel`. No generation is created (the messages are complete) and no title generation starts. Messages refer to their parent by `key`, the parent listed first; a duplicate `key`, a `parentKey` that is not an earlier message's `key`, an unknown `activeLeafKey` or a `model` on a user message fail with 400 validation_error. Asides follow the rules of posting messages, and the active leaf must be outside them (400 invalid_aside). Files must be uploaded first (`POST /api/blobs`) and referred to by hash (400 invalid_reference for a blob that is not stored, also for the `body` and `raw` of a `tool-result` part), and `source` parts follow the rules of posting messages (400 invalid_sources). A conversation with the same `source.service` and `source.id`, in the trash or not, fails with 409 already_imported, with its ID in `details.conversationId`; once it is deleted for good the source can be imported again. Bodies larger than 64 MB fail with 413 payload_too_large.",
	middleware: [
		bodyLimit({
			maxSize: IMPORT_MAX_BYTES,
			onError: () => {
				throw new ApiError(
					413,
					"payload_too_large",
					`The request exceeds ${IMPORT_MAX_BYTES} bytes`,
				);
			},
		}),
	],
	request: {
		body: {
			content: {
				"application/json": { schema: ImportConversationBodySchema },
			},
			required: true,
		},
	},
	responses: {
		201: {
			description:
				"The created conversation as `GET /api/conversations/{id}` returns it, and the ID of the message created for each `key`",
			content: {
				"application/json": { schema: ImportConversationResultSchema },
			},
		},
		...errorResponses(BODY_ERRORS, {
			400: ["invalid_reference", "invalid_aside", "invalid_sources"],
			409: ["already_imported"],
			413: ["payload_too_large"],
		}),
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
		...errorResponses({ 404: ["not_found"] }),
	},
});

const updateRoute = createRoute({
	method: "patch",
	path: "/conversations/{id}",
	tags,
	summary: "Update the title, default settings, active leaf or project",
	description:
		"The active leaf must be a message of the conversation outside its asides (400 invalid_aside for an aside root or a message below one).",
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
		...errorResponses(BODY_ERRORS, {
			400: ["invalid_reference", "invalid_aside"],
			404: ["not_found"],
		}),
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
		...errorResponses({ 404: ["not_found"] }),
	},
});

const restoreRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/restore",
	tags,
	summary: "Restore a soft-deleted conversation",
	description:
		"Fails with 409 project_deleted, changing nothing, when the conversation's project is in the trash: restore the project instead.",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The restored conversation",
			content: { "application/json": { schema: ConversationSchema } },
		},
		...errorResponses({ 404: ["not_found"], 409: ["project_deleted"] }),
	},
});

const purgeRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/purge",
	tags,
	summary: "Delete a conversation in the trash for good",
	description:
		"Deletes the conversation with its messages, generations (with their steps and raw data) and search entries; it cannot be restored. Its running generations are aborted first. Blobs no other conversation refers to are deleted afterwards, once no generation runs. Fails with 409 not_deleted when the conversation is not in the trash.",
	request: { params: IdParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses({ 404: ["not_found"], 409: ["not_deleted"] }),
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
		...errorResponses({ 404: ["not_found"] }),
	},
});

const postMessagesRoute = createRoute({
	method: "post",
	path: "/conversations/{id}/messages",
	tags,
	summary: "Add a node and/or generate a reply",
	description:
		"Send (user message + generate), edit (user message + generate under the original's parent), regenerate (generate under a user message), or add a message without generating. The generation is returned as `GET /api/generations/{id}` returns it, with the reply's id in `messageId`. A generation must follow a user message. Nothing can be added under a reply that is still being generated (409 parent_streaming). A user message with `aside` starts an aside under an assistant message (400 invalid_aside otherwise); nothing added inside an aside changes the active leaf, and replies there start no title generation. A `file` part, and a `tool-result` part's `body` and `raw`, must refer to a stored blob (see `POST /api/blobs`; 400 invalid_reference otherwise). `source` parts (the sources that the `cite` markers of the text refer to; never sent to the model) can only be on an assistant message, each with its own `sourceId` (400 invalid_sources otherwise).",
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
		...errorResponses(BODY_ERRORS, {
			400: [
				"empty_request",
				"invalid_reference",
				"invalid_generation_position",
				"invalid_aside",
				"invalid_sources",
				"invalid_settings",
			],
			404: ["not_found"],
			409: [
				"parent_streaming",
				"provider_not_found",
				"settings_not_configured",
			],
			503: ["shutting_down"],
		}),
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
			parentId: z.string().openapi({
				description:
					"The node the generation would follow; empty for the root position",
			}),
		}),
	},
	responses: {
		200: {
			description: "The effective settings and where they come from",
			content: { "application/json": { schema: EffectiveSettingsSchema } },
		},
		...errorResponses({
			400: ["invalid_reference"],
			404: ["not_found"],
			409: ["settings_not_configured"],
		}),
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
		...errorResponses({
			400: ["empty_conversation", "invalid_settings"],
			404: ["not_found"],
			409: [
				"parent_streaming",
				"title_generation_running",
				"provider_not_found",
				"settings_not_configured",
			],
			503: ["shutting_down"],
		}),
	},
});

function requireConversation<T>(value: T | undefined, id: string): T {
	if (value === undefined) throw notFound(`conversation ${id} not found`);
	return value;
}

export function conversationRoutes(deps: AppDeps) {
	const { db, config, runner, events } = deps;
	const view = (row: Conversation) =>
		conversationView(withConversationStatus(db, row));
	const publish = (id: string, detail = true) =>
		events.publish({ type: "conversation", id, detail });
	return createRouter()
		.openapi(listRoute, (c) => {
			const { sourceService, sourceId, ...query } = c.req.valid("query");
			const page = listConversations(db, {
				...query,
				...(sourceService === undefined
					? {}
					: {
							source: {
								service: sourceService,
								...(sourceId === undefined ? {} : { id: sourceId }),
							},
						}),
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
				projectId: body.projectId,
			});
			publish(conversation.id);
			return c.json(view(conversation), 201);
		})
		.openapi(importRoute, (c) => {
			const result = importConversation(db, c.req.valid("json"));
			const { conversation } = result;
			publish(conversation.id);
			if (conversation.projectId !== null) {
				events.publish({ type: "project", projectId: conversation.projectId });
			}
			return c.json(
				{
					conversation: {
						...view(conversation),
						messages: messageViews(db, listMessages(db, conversation.id)),
					},
					messageIds: result.messageIds,
				},
				201,
			);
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
			publish(id);
			return c.json(view(conversation), 200);
		})
		.openapi(deleteRoute, (c) => {
			const { id } = c.req.valid("param");
			const conversation = requireConversation(
				softDeleteConversation(db, id),
				id,
			);
			publish(id);
			return c.json(view(conversation), 200);
		})
		.openapi(restoreRoute, (c) => {
			const { id } = c.req.valid("param");
			const conversation = requireConversation(restoreConversation(db, id), id);
			publish(id);
			return c.json(view(conversation), 200);
		})
		.openapi(purgeRoute, async (c) => {
			const { id } = c.req.valid("param");
			await runner.purgeConversation(id);
			return c.body(null, 204);
		})
		.openapi(seenRoute, (c) => {
			const { id } = c.req.valid("param");
			if (!markConversationSeen(db, id)) {
				throw notFound(`conversation ${id} not found`);
			}
			publish(id, false);
			return c.body(null, 204);
		})
		.openapi(postMessagesRoute, (c) => {
			const { id } = c.req.valid("param");
			const body = c.req.valid("json");
			const result = runner.postMessages({
				conversationId: id,
				parentId: body.parentId,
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
			return c.json(
				resolveEffectiveSettings(
					{ db, config: config.getConfig() },
					id,
					parentId === "" ? null : parentId,
				),
				200,
			);
		});
}
