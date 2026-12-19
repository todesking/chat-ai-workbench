import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	sql,
} from "drizzle-orm";
import {
	type MessageContent,
	MessageContentSchema,
} from "../shared/content.ts";
import {
	type MessageAside,
	MessageAsideSchema,
	type MessageRole,
} from "../shared/conversation.ts";
import type { GenerationStatus } from "../shared/generation.ts";
import { uuidv7 } from "../uuid.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import {
	conversations,
	generations,
	type Message,
	messages,
} from "./schema.ts";

export type AddMessageInput = {
	conversationId: string;
	parentId: string | null;
	role: MessageRole;
	content: MessageContent;
	generationId?: string | null;
	// Marks the message as the root of an aside.
	aside?: MessageAside | null;
	now?: number;
};

export function addMessage(db: Db, input: AddMessageInput): Message {
	const now = input.now ?? Date.now();
	const content = MessageContentSchema.parse(input.content);
	const aside =
		input.aside == null ? null : MessageAsideSchema.parse(input.aside);
	return db.transaction((tx) => {
		const conversation = tx
			.select({ id: conversations.id })
			.from(conversations)
			.where(eq(conversations.id, input.conversationId))
			.get();
		if (conversation === undefined) {
			throw new RepositoryError(
				"not_found",
				`conversation ${input.conversationId} not found`,
			);
		}
		if (input.parentId !== null) {
			const parent = tx
				.select({ id: messages.id })
				.from(messages)
				.where(
					and(
						eq(messages.id, input.parentId),
						eq(messages.conversationId, input.conversationId),
					),
				)
				.get();
			if (parent === undefined) {
				throw new RepositoryError(
					"invalid_reference",
					`parent ${input.parentId} does not belong to conversation ${input.conversationId}`,
				);
			}
		}
		if (input.generationId != null) {
			const generation = tx
				.select({ id: generations.id })
				.from(generations)
				.where(
					and(
						eq(generations.id, input.generationId),
						eq(generations.conversationId, input.conversationId),
					),
				)
				.get();
			if (generation === undefined) {
				throw new RepositoryError(
					"invalid_reference",
					`generation ${input.generationId} does not belong to conversation ${input.conversationId}`,
				);
			}
		}
		const message = tx
			.insert(messages)
			.values({
				id: uuidv7(now),
				conversationId: input.conversationId,
				parentId: input.parentId,
				role: input.role,
				content,
				generationId: input.generationId ?? null,
				createdAt: now,
				aside,
			})
			.returning()
			.get();
		tx.update(conversations)
			.set({ updatedAt: now })
			.where(eq(conversations.id, input.conversationId))
			.run();
		return message;
	});
}

export function getMessage(db: Db, id: string): Message | undefined {
	return db.select().from(messages).where(eq(messages.id, id)).get();
}

// Unknown ids are skipped; the order is unspecified.
export function getMessages(db: Db, ids: readonly string[]): Message[] {
	if (ids.length === 0) return [];
	return db
		.select()
		.from(messages)
		.where(inArray(messages.id, [...new Set(ids)]))
		.all();
}

// The message written by a generation (none for title generations).
export function getMessageByGenerationId(
	db: Db,
	generationId: string,
): Message | undefined {
	return db
		.select()
		.from(messages)
		.where(eq(messages.generationId, generationId))
		.get();
}

export function listMessages(db: Db, conversationId: string): Message[] {
	return db
		.select()
		.from(messages)
		.where(eq(messages.conversationId, conversationId))
		.orderBy(asc(messages.createdAt), asc(messages.id))
		.all();
}

// A message is in the state of the generation that writes it. One without a
// generation is complete.
export function getMessageStatus(
	db: Db,
	message: Pick<Message, "generationId">,
): GenerationStatus {
	if (message.generationId === null) return "complete";
	const generation = db
		.select({ status: generations.status })
		.from(generations)
		.where(eq(generations.id, message.generationId))
		.get();
	return generation?.status ?? "complete";
}

// Only messages whose generation is running can change; finished messages
// are immutable.
export function updateStreamingMessage(
	db: Db,
	id: string,
	input: { content: MessageContent },
): Message {
	const content = MessageContentSchema.parse(input.content);
	return db.transaction((tx) => {
		const current = tx
			.select({ generationId: messages.generationId })
			.from(messages)
			.where(eq(messages.id, id))
			.get();
		if (current === undefined) {
			throw new RepositoryError("not_found", `message ${id} not found`);
		}
		const status = getMessageStatus(db, current);
		if (status !== "running") {
			throw new RepositoryError(
				"immutable",
				`message ${id} is ${status} and can no longer change`,
			);
		}
		return tx
			.update(messages)
			.set({ content })
			.where(eq(messages.id, id))
			.returning()
			.get();
	});
}

function selectByIdsInOrder(db: Db, ids: string[]): Message[] {
	if (ids.length === 0) return [];
	const rows = db
		.select()
		.from(messages)
		.where(inArray(messages.id, ids))
		.all();
	const byId = new Map(rows.map((row) => [row.id, row]));
	return ids.flatMap((id) => {
		const row = byId.get(id);
		return row === undefined ? [] : [row];
	});
}

// Whether the message or one of its ancestors is the root of an aside.
export function hasAsideAncestor(db: Db, messageId: string): boolean {
	const visited = new Set<string>();
	let id: string | null = messageId;
	while (id !== null && !visited.has(id)) {
		visited.add(id);
		const row:
			| { parentId: string | null; aside: MessageAside | null }
			| undefined = db
			.select({ parentId: messages.parentId, aside: messages.aside })
			.from(messages)
			.where(eq(messages.id, id))
			.get();
		if (row === undefined) return false;
		if (row.aside !== null) return true;
		id = row.parentId;
	}
	return false;
}

// Returns the path from the root to `leafId` (root first), or an empty array
// if the message does not exist.
export function getPathToRoot(db: Db, leafId: string): Message[] {
	const ids = db
		.all<{ id: string }>(sql`
			WITH RECURSIVE path(id, parent_id, depth) AS (
				SELECT id, parent_id, 0 FROM messages WHERE id = ${leafId}
				UNION ALL
				SELECT m.id, m.parent_id, p.depth + 1
				FROM messages m JOIN path p ON m.id = p.parent_id
			)
			SELECT id FROM path ORDER BY depth DESC
		`)
		.map((row) => row.id);
	return selectByIdsInOrder(db, ids);
}

// Siblings share the parent (roots share the conversation); the result
// includes the message itself, oldest first.
export function listSiblings(db: Db, messageId: string): Message[] {
	const message = getMessage(db, messageId);
	if (message === undefined) return [];
	return db
		.select()
		.from(messages)
		.where(
			and(
				eq(messages.conversationId, message.conversationId),
				message.parentId === null
					? isNull(messages.parentId)
					: eq(messages.parentId, message.parentId),
			),
		)
		.orderBy(asc(messages.createdAt), asc(messages.id))
		.all();
}

// The generation of the nearest earlier version of a message: among its
// siblings of the same role outside asides, in the order of `listSiblings`,
// the closest one before it that has a generation.
export function findPreviousVersionGenerationId(
	db: Db,
	message: Pick<
		Message,
		"id" | "conversationId" | "parentId" | "role" | "createdAt"
	>,
): string | undefined {
	const row = db
		.select({ generationId: messages.generationId })
		.from(messages)
		.where(
			and(
				eq(messages.conversationId, message.conversationId),
				message.parentId === null
					? isNull(messages.parentId)
					: eq(messages.parentId, message.parentId),
				eq(messages.role, message.role),
				isNull(messages.aside),
				isNotNull(messages.generationId),
				or(
					lt(messages.createdAt, message.createdAt),
					and(
						eq(messages.createdAt, message.createdAt),
						lt(messages.id, message.id),
					),
				),
			),
		)
		.orderBy(desc(messages.createdAt), desc(messages.id))
		.limit(1)
		.get();
	return row?.generationId ?? undefined;
}

// The most recently created leaf in the subtree rooted at `messageId`
// (the message itself if it has no children).
export function findLatestLeaf(db: Db, messageId: string): Message | undefined {
	const row = db.get<{ id: string } | undefined>(sql`
		WITH RECURSIVE subtree(id) AS (
			SELECT id FROM messages WHERE id = ${messageId}
			UNION ALL
			SELECT m.id FROM messages m JOIN subtree s ON m.parent_id = s.id
		)
		SELECT m.id FROM messages m JOIN subtree s ON m.id = s.id
		WHERE NOT EXISTS (SELECT 1 FROM messages c WHERE c.parent_id = m.id)
		ORDER BY m.created_at DESC, m.id DESC
		LIMIT 1
	`);
	return row === undefined ? undefined : getMessage(db, row.id);
}
