import {
	and,
	desc,
	eq,
	getTableColumns,
	isNotNull,
	isNull,
	lt,
	or,
	sql,
} from "drizzle-orm";
import type { ConversationListState } from "../shared/conversation.ts";
import {
	type GenerationSettings,
	GenerationSettingsSchema,
} from "../shared/settings.ts";
import { uuidv7 } from "../uuid.ts";
import {
	type CursorConditions,
	checkPageSize,
	decodeCursor,
	encodeCursor,
} from "./cursor.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { hasAsideAncestor } from "./messages.ts";
import { projectState } from "./projects.ts";
import {
	type Conversation,
	conversations,
	generations,
	messages,
} from "./schema.ts";

export type CreateConversationInput = {
	title?: string | null;
	defaultSettings?: GenerationSettings | null;
	projectId?: string | null;
	now?: number;
};

// Throws RepositoryError invalid_reference for a project that does not exist
// or is in the trash.
export function createConversation(
	db: Db,
	input: CreateConversationInput = {},
): Conversation {
	const now = input.now ?? Date.now();
	const defaultSettings =
		input.defaultSettings == null
			? null
			: GenerationSettingsSchema.parse(input.defaultSettings);
	return db.transaction(() => {
		if (input.projectId != null) checkProject(db, input.projectId);
		return db
			.insert(conversations)
			.values({
				id: uuidv7(now),
				title: input.title ?? null,
				createdAt: now,
				updatedAt: now,
				defaultSettings,
				projectId: input.projectId ?? null,
			})
			.returning()
			.get();
	});
}

// Throws RepositoryError invalid_reference for a project that does not exist
// or is in the trash.
export function checkProject(db: Db, projectId: string): void {
	const state = projectState(db, projectId);
	if (state !== "active") {
		throw new RepositoryError(
			"invalid_reference",
			state === undefined
				? `project ${projectId} not found`
				: `project ${projectId} is in the trash`,
		);
	}
}

export function getConversation(db: Db, id: string): Conversation | undefined {
	return db.select().from(conversations).where(eq(conversations.id, id)).get();
}

// The state of a conversation's reply generations (title generations are not
// counted). unseenResult is the status of the newest reply generation that
// finished after seen_at, aborted ones aside (null when there is none or
// seen_at was never recorded).
export type ConversationStatus = {
	running: boolean;
	unseenResult: "complete" | "error" | null;
};

export type ConversationWithStatus = Conversation & ConversationStatus;

// Written as plain SQL: drizzle leaves column names unqualified in a
// single-table select, which breaks the correlated subqueries.
const statusColumns = {
	running:
		sql<boolean>`exists (select 1 from generations g where g.conversation_id = conversations.id and g.purpose = 'reply' and g.status = 'running')`.mapWith(
			(v) => v === 1,
		),
	unseenResult: sql<
		ConversationStatus["unseenResult"]
	>`case when conversations.seen_at is null then null else (select g.status from generations g where g.conversation_id = conversations.id and g.purpose = 'reply' and g.status in ('complete', 'error') and g.finished_at > conversations.seen_at order by g.finished_at desc, g.id desc limit 1) end`,
};

const columnsWithStatus = {
	...getTableColumns(conversations),
	...statusColumns,
};

export function getConversationWithStatus(
	db: Db,
	id: string,
): ConversationWithStatus | undefined {
	return db
		.select(columnsWithStatus)
		.from(conversations)
		.where(eq(conversations.id, id))
		.get();
}

// Adds the status of the conversation to a row read or written elsewhere.
export function withConversationStatus(
	db: Db,
	row: Conversation,
): ConversationWithStatus {
	const status = db
		.select(statusColumns)
		.from(conversations)
		.where(eq(conversations.id, row.id))
		.get();
	return {
		...row,
		running: status?.running ?? false,
		unseenResult: status?.unseenResult ?? null,
	};
}

// Records that the user saw the conversation. updated_at is left untouched so
// the list order does not change. Returns false if the conversation does not
// exist or is deleted.
export function markConversationSeen(
	db: Db,
	id: string,
	now: number = Date.now(),
): boolean {
	const updated = db
		.update(conversations)
		.set({ seenAt: now })
		.where(and(eq(conversations.id, id), isNull(conversations.deletedAt)))
		.returning({ id: conversations.id })
		.get();
	return updated !== undefined;
}

export type ListConversationsOptions = {
	limit?: number;
	cursor?: string;
	// Whether to list the conversations out of the trash (default), those in it
	// or both.
	state?: ConversationListState;
	// Lists only the conversations of the project. Without it and the
	// source, the conversations of projects in the trash are left out.
	projectId?: string;
	// Lists only the conversations imported from the service (and with the
	// ID there, when given), those of projects in the trash included.
	source?: { service: string; id?: string };
};

export type ConversationPage = {
	items: ConversationWithStatus[];
	nextCursor: string | undefined;
};

export const DEFAULT_CONVERSATION_PAGE_SIZE = 50;

// Ordered by updated_at (deleted_at for the state "deleted") descending, with
// id as the tie-breaker.
export function listConversations(
	db: Db,
	options: ListConversationsOptions = {},
): ConversationPage {
	const limit = options.limit ?? DEFAULT_CONVERSATION_PAGE_SIZE;
	const state = options.state ?? "active";
	checkPageSize(limit);
	const projectId = options.projectId ?? null;
	const sourceService = options.source?.service ?? null;
	const sourceId = options.source?.id ?? null;
	const conditions: CursorConditions = [
		"conversations",
		state,
		projectId,
		sourceService,
		sourceId,
	];
	const after =
		options.cursor === undefined
			? undefined
			: decodeCursor(options.cursor, conditions);
	const sortColumn =
		state === "deleted" ? conversations.deletedAt : conversations.updatedAt;
	const rows = db
		.select(columnsWithStatus)
		.from(conversations)
		.where(
			and(
				stateCondition(state),
				projectId !== null
					? eq(conversations.projectId, projectId)
					: sourceService === null
						? outOfTrashedProjects(state)
						: undefined,
				sourceService === null
					? undefined
					: eq(conversations.sourceService, sourceService),
				sourceId === null ? undefined : eq(conversations.sourceId, sourceId),
				after === undefined
					? undefined
					: or(
							lt(sortColumn, after.key),
							and(eq(sortColumn, after.key), lt(conversations.id, after.id)),
						),
			),
		)
		.orderBy(desc(sortColumn), desc(conversations.id))
		.limit(limit + 1)
		.all();
	const items = rows.slice(0, limit);
	const last = items.at(-1);
	return {
		items,
		nextCursor:
			rows.length > limit && last !== undefined
				? encodeCursor({ key: cursorKey(last, state), id: last.id }, conditions)
				: undefined,
	};
}

// The conversations of a project in the trash are all in the trash too.
function outOfTrashedProjects(state: ConversationListState) {
	if (state === "active") return undefined;
	return sql`not exists (select 1 from projects p where p.id = conversations.project_id and p.deleted_at is not null)`;
}

function stateCondition(state: ConversationListState) {
	switch (state) {
		case "active":
			return isNull(conversations.deletedAt);
		case "deleted":
			return isNotNull(conversations.deletedAt);
		case "all":
			return undefined;
	}
}

function cursorKey(row: Conversation, state: ConversationListState): number {
	if (state !== "deleted") return row.updatedAt;
	if (row.deletedAt === null) {
		throw new Error(`conversation ${row.id} is not deleted`);
	}
	return row.deletedAt;
}

export type UpdateConversationInput = {
	title?: string | null;
	defaultSettings?: GenerationSettings | null;
	activeLeafId?: string | null;
	// null: out of any project.
	projectId?: string | null;
};

// updated_at tracks message activity, so metadata edits (moving the
// conversation between projects included) leave it untouched. A moved
// conversation is no longer one moved to the trash with its project. Throws
// RepositoryError invalid_reference for a project that does not exist or is
// in the trash or a message of another conversation, invalid_aside for an
// active leaf inside an aside.
export function updateConversation(
	db: Db,
	id: string,
	input: UpdateConversationInput,
): Conversation | undefined {
	return db.transaction((tx) => {
		const current = tx
			.select()
			.from(conversations)
			.where(eq(conversations.id, id))
			.get();
		if (current === undefined) return undefined;
		if (input.activeLeafId != null) {
			const leaf = tx
				.select({ id: messages.id })
				.from(messages)
				.where(
					and(
						eq(messages.id, input.activeLeafId),
						eq(messages.conversationId, id),
					),
				)
				.get();
			if (leaf === undefined) {
				throw new RepositoryError(
					"invalid_reference",
					`message ${input.activeLeafId} does not belong to conversation ${id}`,
				);
			}
			if (hasAsideAncestor(db, input.activeLeafId)) {
				throw new RepositoryError(
					"invalid_aside",
					`message ${input.activeLeafId} is inside an aside and cannot be the active leaf`,
				);
			}
		}
		if (input.projectId != null) checkProject(db, input.projectId);
		const values: Partial<typeof conversations.$inferInsert> = {};
		if (input.title !== undefined) values.title = input.title;
		if (input.defaultSettings !== undefined) {
			values.defaultSettings =
				input.defaultSettings === null
					? null
					: GenerationSettingsSchema.parse(input.defaultSettings);
		}
		if (input.activeLeafId !== undefined) {
			values.activeLeafId = input.activeLeafId;
		}
		if (
			input.projectId !== undefined &&
			input.projectId !== current.projectId
		) {
			values.projectId = input.projectId;
			values.deletedWithProject = false;
		}
		if (Object.keys(values).length === 0) return current;
		return tx
			.update(conversations)
			.set(values)
			.where(eq(conversations.id, id))
			.returning()
			.get();
	});
}

export function softDeleteConversation(
	db: Db,
	id: string,
	now: number = Date.now(),
): Conversation | undefined {
	return db.transaction((tx) => {
		const current = tx
			.select()
			.from(conversations)
			.where(eq(conversations.id, id))
			.get();
		if (current === undefined || current.deletedAt !== null) return current;
		return tx
			.update(conversations)
			.set({ deletedAt: now })
			.where(eq(conversations.id, id))
			.returning()
			.get();
	});
}

// Throws RepositoryError project_deleted, changing nothing, when the
// conversation's project is in the trash: it comes back with the project.
export function restoreConversation(
	db: Db,
	id: string,
): Conversation | undefined {
	return db.transaction(() => {
		const current = getConversation(db, id);
		if (current === undefined) return undefined;
		if (
			current.projectId !== null &&
			projectState(db, current.projectId) === "deleted"
		) {
			throw new RepositoryError(
				"project_deleted",
				`the project of conversation ${id} is in the trash`,
			);
		}
		if (current.deletedAt === null) return current;
		return db
			.update(conversations)
			.set({ deletedAt: null, deletedWithProject: false })
			.where(eq(conversations.id, id))
			.returning()
			.get();
	});
}

// Throws RepositoryError: not_found, or not_deleted when the conversation is
// not in the trash.
export function checkPurgeable(db: Db, id: string): void {
	const current = db
		.select({ deletedAt: conversations.deletedAt })
		.from(conversations)
		.where(eq(conversations.id, id))
		.get();
	if (current === undefined) {
		throw new RepositoryError("not_found", `conversation ${id} not found`);
	}
	if (current.deletedAt === null) {
		throw new RepositoryError(
			"not_deleted",
			`conversation ${id} is not in the trash`,
		);
	}
}

// Deletes a conversation in the trash with its messages, generations and
// search documents (see checkPurgeable for the errors). Returns the ids of the
// deleted generations.
export function purgeConversation(db: Db, id: string): string[] {
	return db.transaction(() => {
		checkPurgeable(db, id);
		const generationIds = db
			.select({ id: generations.id })
			.from(generations)
			.where(eq(generations.conversationId, id))
			.all()
			.map((row) => row.id);
		// Deleting a long chain of messages through the parent_id cascade
		// exceeds SQLite's trigger depth limit.
		db.update(messages)
			.set({ parentId: null })
			.where(eq(messages.conversationId, id))
			.run();
		db.delete(conversations).where(eq(conversations.id, id)).run();
		return generationIds;
	});
}
