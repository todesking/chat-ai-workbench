import { and, desc, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import {
	type GenerationSettings,
	GenerationSettingsSchema,
} from "../settings.ts";
import { uuidv7 } from "../uuid.ts";
import { checkPageSize, decodeCursor, encodeCursor } from "./cursor.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { type Conversation, conversations, messages } from "./schema.ts";

export type CreateConversationInput = {
	title?: string | null;
	defaultSettings?: GenerationSettings | null;
	now?: number;
};

export function createConversation(
	db: Db,
	input: CreateConversationInput = {},
): Conversation {
	const now = input.now ?? Date.now();
	return db
		.insert(conversations)
		.values({
			id: uuidv7(now),
			title: input.title ?? null,
			createdAt: now,
			updatedAt: now,
			defaultSettings:
				input.defaultSettings == null
					? null
					: GenerationSettingsSchema.parse(input.defaultSettings),
		})
		.returning()
		.get();
}

export function getConversation(db: Db, id: string): Conversation | undefined {
	return db.select().from(conversations).where(eq(conversations.id, id)).get();
}

export type ListConversationsOptions = {
	limit?: number;
	cursor?: string;
	includeDeleted?: boolean;
	// Only deleted conversations, ordered by deleted_at instead of updated_at.
	// includeDeleted is ignored when set.
	deletedOnly?: boolean;
};

export type ConversationPage = {
	items: Conversation[];
	nextCursor: string | undefined;
};

export const DEFAULT_CONVERSATION_PAGE_SIZE = 50;

// Ordered by updated_at (deleted_at with deletedOnly) descending, with id as
// the tie-breaker.
export function listConversations(
	db: Db,
	options: ListConversationsOptions = {},
): ConversationPage {
	const limit = options.limit ?? DEFAULT_CONVERSATION_PAGE_SIZE;
	checkPageSize(limit);
	const after =
		options.cursor === undefined ? undefined : decodeCursor(options.cursor);
	const deletedOnly = options.deletedOnly === true;
	const sortColumn = deletedOnly
		? conversations.deletedAt
		: conversations.updatedAt;
	const filter = deletedOnly
		? isNotNull(conversations.deletedAt)
		: options.includeDeleted
			? undefined
			: isNull(conversations.deletedAt);
	const rows = db
		.select()
		.from(conversations)
		.where(
			and(
				filter,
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
				? encodeCursor({ key: cursorKey(last, deletedOnly), id: last.id })
				: undefined,
	};
}

function cursorKey(row: Conversation, deletedOnly: boolean): number {
	if (!deletedOnly) return row.updatedAt;
	if (row.deletedAt === null) {
		throw new Error(`conversation ${row.id} is not deleted`);
	}
	return row.deletedAt;
}

export type UpdateConversationInput = {
	title?: string | null;
	defaultSettings?: GenerationSettings | null;
	activeLeafId?: string | null;
};

// updated_at tracks message activity, so metadata edits leave it untouched.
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
		}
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

export function restoreConversation(
	db: Db,
	id: string,
): Conversation | undefined {
	return (
		db
			.update(conversations)
			.set({ deletedAt: null })
			.where(and(eq(conversations.id, id), isNotNull(conversations.deletedAt)))
			.returning()
			.get() ?? getConversation(db, id)
	);
}
