import type {
	GenerationErrorInfo,
	GenerationSettings,
	JsonValue,
	MessageAside,
	MessageContent,
	ModelContext,
	ProjectContext,
	ProviderSnapshot,
	ResponseChunk,
	ToolOptions,
} from "@caw/shared";
import { sql } from "drizzle-orm";
import {
	type AnySQLiteColumn,
	blob,
	foreignKey,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	// The preset of new chats in the project (null: the default preset).
	presetId: text("preset_id"),
	instructions: text("instructions"),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
	// When the project was moved to the trash (null: out of the trash).
	deletedAt: integer("deleted_at"),
});

export const conversations = sqliteTable(
	"conversations",
	{
		id: text("id").primaryKey(),
		title: text("title"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		deletedAt: integer("deleted_at"),
		// When the user last saw the conversation (null: never recorded).
		seenAt: integer("seen_at"),
		activeLeafId: text("active_leaf_id").references(
			(): AnySQLiteColumn => messages.id,
			{ onDelete: "set null" },
		),
		defaultSettings: text("default_settings", {
			mode: "json",
		}).$type<GenerationSettings>(),
		projectId: text("project_id").references(() => projects.id, {
			onDelete: "set null",
		}),
		// Moved to the trash with its project, and restored with it.
		deletedWithProject: integer("deleted_with_project", { mode: "boolean" })
			.notNull()
			.default(false),
		// Where an imported conversation comes from: the service, the
		// conversation's ID there and when it was last updated there. Null for
		// conversations made here.
		sourceService: text("source_service"),
		sourceId: text("source_id"),
		sourceUpdatedAt: integer("source_updated_at"),
	},
	(t) => [
		index("conversations_updated_at_idx").on(t.updatedAt),
		index("conversations_project_id_updated_at_idx").on(
			t.projectId,
			t.updatedAt,
		),
		uniqueIndex("conversations_source_idx").on(t.sourceService, t.sourceId),
	],
);

export const messages = sqliteTable(
	"messages",
	{
		id: text("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversations.id, { onDelete: "cascade" }),
		parentId: text("parent_id").references((): AnySQLiteColumn => messages.id, {
			onDelete: "cascade",
		}),
		role: text("role", { enum: ["user", "assistant"] }).notNull(),
		content: text("content", { mode: "json" })
			.$type<MessageContent>()
			.notNull(),
		// The generation that writes the message; it alone holds the message's
		// state (see getMessageStatus).
		generationId: text("generation_id").references(() => generations.id, {
			onDelete: "set null",
		}),
		createdAt: integer("created_at").notNull(),
		// Set on the root of an aside only.
		aside: text("aside", { mode: "json" }).$type<MessageAside>(),
		// The model that wrote an imported reply, as named by its source.
		importedModel: text("imported_model"),
	},
	(t) => [
		index("messages_conversation_id_idx").on(t.conversationId),
		index("messages_parent_id_idx").on(t.parentId),
		uniqueIndex("messages_generation_id_idx").on(t.generationId),
	],
);

export const generations = sqliteTable(
	"generations",
	{
		id: text("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversations.id, { onDelete: "cascade" }),
		purpose: text("purpose", { enum: ["reply", "title"] }).notNull(),
		presetId: text("preset_id"),
		provider: text("provider").notNull(),
		model: text("model_id").notNull(),
		settings: text("settings", { mode: "json" })
			.$type<GenerationSettings>()
			.notNull(),
		providerSnapshot: text("provider_snapshot", { mode: "json" })
			.$type<ProviderSnapshot>()
			.notNull(),
		inputMessageIds: text("input_message_ids", { mode: "json" })
			.$type<string[]>()
			.notNull(),
		status: text("status", {
			enum: ["running", "complete", "error", "aborted"],
		}).notNull(),
		error: text("error", { mode: "json" }).$type<GenerationErrorInfo>(),
		startedAt: integer("started_at").notNull(),
		finishedAt: integer("finished_at"),
		// The output parts recorded when the generation finished. Null while
		// running, when the generation was cut off or its result could not be
		// saved, and for old title generations.
		output: text("output", { mode: "json" }).$type<MessageContent>(),
		// The options the enabled tools ran with, saved once they were resolved
		// at the start. Null without tools, for title generations, generations
		// that failed before and older generations.
		toolOptions: text("tool_options", { mode: "json" }).$type<ToolOptions>(),
		// What a reply generation was given of its conversation's project. Null
		// outside projects, for title generations and older generations.
		projectContext: text("project_context", {
			mode: "json",
		}).$type<ProjectContext>(),
	},
	(t) => [
		index("generations_started_at_idx").on(t.startedAt),
		index("generations_conversation_id_started_at_idx").on(
			t.conversationId,
			t.startedAt,
		),
	],
);

// The LLM calls of a generation, numbered from 0 without gaps. Columns of
// values that were not reported (or not known yet) are null.
export const generationLlmCalls = sqliteTable(
	"generation_llm_calls",
	{
		generationId: text("generation_id")
			.notNull()
			.references(() => generations.id, { onDelete: "cascade" }),
		call: integer("call").notNull(),
		startedAt: integer("started_at").notNull(),
		finishedAt: integer("finished_at"),
		finishReason: text("finish_reason"),
		inputTokens: integer("input_tokens"),
		outputTokens: integer("output_tokens"),
		totalTokens: integer("total_tokens"),
		reasoningTokens: integer("reasoning_tokens"),
		cachedInputTokens: integer("cached_input_tokens"),
		cacheWriteInputTokens: integer("cache_write_input_tokens"),
		// The usage as the provider returned it.
		providerUsage: text("provider_usage", { mode: "json" }).$type<unknown>(),
		// The output parts the call wrote, [output_start, output_end) in the
		// generation's output; output_end is null until the call ends.
		outputStart: integer("output_start").notNull(),
		outputEnd: integer("output_end"),
		// What the call gave the model.
		context: text("context", { mode: "json" }).$type<ModelContext>().notNull(),
		// How many tool results the context elides.
		elidedToolResults: integer("elided_tool_results").notNull().default(0),
	},
	(t) => [
		primaryKey({ columns: [t.generationId, t.call] }),
		// SQLite reads through the context to get to the column after it; the
		// index gives the count without that.
		index("generation_llm_calls_elided_tool_results_idx").on(
			t.generationId,
			t.call,
			t.elidedToolResults,
		),
	],
);

// The request body of each LLM call, the same for all its attempts.
export const generationRequests = sqliteTable(
	"generation_requests",
	{
		generationId: text("generation_id").notNull(),
		call: integer("call").notNull(),
		requestBody: text("request_body").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.generationId, t.call] }),
		foreignKey({
			columns: [t.generationId, t.call],
			foreignColumns: [
				generationLlmCalls.generationId,
				generationLlmCalls.call,
			],
		}).onDelete("cascade"),
	],
);

// The HTTP requests of an LLM call, retries included.
export const generationAttempts = sqliteTable(
	"generation_attempts",
	{
		generationId: text("generation_id").notNull(),
		call: integer("call").notNull(),
		attempt: integer("attempt").notNull(),
		startedAt: integer("started_at").notNull(),
		finishedAt: integer("finished_at"),
		// The HTTP status of the response.
		status: integer("status"),
		error: text("error"),
	},
	(t) => [
		primaryKey({ columns: [t.generationId, t.call, t.attempt] }),
		foreignKey({
			columns: [t.generationId, t.call],
			foreignColumns: [
				generationLlmCalls.generationId,
				generationLlmCalls.call,
			],
		}).onDelete("cascade"),
	],
);

// The response chunks of an attempt, in rows of consecutive chunks appended
// while streaming. A chunk's `t` is in milliseconds from the attempt's start.
export const generationResponseChunks = sqliteTable(
	"generation_response_chunks",
	{
		generationId: text("generation_id").notNull(),
		call: integer("call").notNull(),
		attempt: integer("attempt").notNull(),
		// The position of the row's first chunk within the attempt, from 0.
		seq: integer("seq").notNull(),
		chunks: text("chunks", { mode: "json" }).$type<ResponseChunk[]>().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.generationId, t.call, t.attempt, t.seq] }),
		foreignKey({
			columns: [t.generationId, t.call, t.attempt],
			foreignColumns: [
				generationAttempts.generationId,
				generationAttempts.call,
				generationAttempts.attempt,
			],
		}).onDelete("cascade"),
	],
);

// The tool runs of a generation, numbered from 0 in the order they started.
export const generationToolRuns = sqliteTable(
	"generation_tool_runs",
	{
		generationId: text("generation_id")
			.notNull()
			.references(() => generations.id, { onDelete: "cascade" }),
		seq: integer("seq").notNull(),
		// The LLM call that asked for the run (null: run by the application,
		// as the URL prefetch).
		call: integer("call"),
		toolCallId: text("tool_call_id").notNull(),
		toolName: text("tool_name").notNull(),
		// The positions of the run's tool-call and tool-result parts in the
		// generation's output; result_part is null until the result is added.
		callPart: integer("call_part").notNull(),
		resultPart: integer("result_part"),
		startedAt: integer("started_at").notNull(),
		finishedAt: integer("finished_at"),
		isError: integer("is_error", { mode: "boolean" }),
	},
	(t) => [
		primaryKey({ columns: [t.generationId, t.seq] }),
		foreignKey({
			columns: [t.generationId, t.call],
			foreignColumns: [
				generationLlmCalls.generationId,
				generationLlmCalls.call,
			],
		}).onDelete("cascade"),
	],
);

export const blobs = sqliteTable("blobs", {
	hash: text("hash").primaryKey(),
	mediaType: text("media_type").notNull(),
	size: integer("size").notNull(),
	data: blob("data", { mode: "buffer" }).notNull(),
	// When the bytes were last uploaded as an attachment (null: never). Kept
	// unreferenced for a while, until the message is sent.
	uploadedAt: integer("uploaded_at"),
});

// Values kept by tools across calls, namespaced by tool name.
export const toolCache = sqliteTable(
	"tool_cache",
	{
		tool: text("tool").notNull(),
		key: text("key").notNull(),
		// A JSON null is stored as SQL NULL.
		value: text("value", { mode: "json" }).$type<JsonValue>(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.tool, t.key] })],
);

// The text searched by search_fts: one row per conversation title and one
// per message (its text parts). Kept in sync by triggers written in a custom
// migration (search-fts), not by application code.
export const searchDocuments = sqliteTable(
	"search_documents",
	{
		// Explicit INTEGER PRIMARY KEY so that VACUUM keeps the FTS rowids.
		id: integer("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversations.id, { onDelete: "cascade" }),
		// Null for the title row.
		messageId: text("message_id")
			.unique()
			.references(() => messages.id, { onDelete: "cascade" }),
		body: text("body").notNull(),
	},
	(t) => [
		index("search_documents_conversation_id_idx").on(t.conversationId),
		uniqueIndex("search_documents_title_idx")
			.on(t.conversationId)
			.where(sql`message_id IS NULL`),
	],
);

export const projectDocuments = sqliteTable(
	"project_documents",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		// The media type of the original file.
		mediaType: text("media_type").notNull(),
		// The blob of the original file.
		fileHash: text("file_hash").notNull(),
		// The blob of the extracted text (file_hash for text documents).
		textHash: text("text_hash").notNull(),
		// The length of the extracted text in code points.
		textChars: integer("text_chars").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [index("project_documents_project_id_idx").on(t.projectId)],
);

// The extracted text of the documents in pieces, searched through
// project_document_fts, which triggers written in a custom migration
// (project-document-fts) keep in sync. Rewritten by the application whenever
// a document's text is saved.
export const projectDocumentChunks = sqliteTable(
	"project_document_chunks",
	{
		// Explicit INTEGER PRIMARY KEY so that VACUUM keeps the FTS rowids.
		id: integer("id").primaryKey(),
		documentId: text("document_id")
			.notNull()
			.references(() => projectDocuments.id, { onDelete: "cascade" }),
		// Where the chunk starts in the extracted text, in code points.
		offset: integer("offset").notNull(),
		body: text("body").notNull(),
	},
	(t) => [
		uniqueIndex("project_document_chunks_document_id_offset_idx").on(
			t.documentId,
			t.offset,
		),
	],
);

export type Project = typeof projects.$inferSelect;
export type ProjectDocument = typeof projectDocuments.$inferSelect;
export type ProjectDocumentChunk = typeof projectDocumentChunks.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Generation = typeof generations.$inferSelect;
export type StoredBlob = typeof blobs.$inferSelect;
