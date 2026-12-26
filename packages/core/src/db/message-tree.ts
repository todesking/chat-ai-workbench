import { eq, sql } from "drizzle-orm";
import type { Db } from "./database.ts";
import { type Message, messages } from "./schema.ts";

export type MessagePathNode = Pick<
	Message,
	"id" | "conversationId" | "parentId" | "role" | "generationId" | "aside"
>;

// The nodes from the root to `leafId` (root first) in a tree already read, or
// an empty array if the tree does not have the leaf. Ends at a missing parent
// and at a cycle.
export function pathInTree<T extends Pick<Message, "parentId">>(
	tree: ReadonlyMap<string, T>,
	leafId: string,
): T[] {
	const path = new Set<T>();
	let node = tree.get(leafId);
	while (node !== undefined && !path.has(node)) {
		path.add(node);
		node = node.parentId === null ? undefined : tree.get(node.parentId);
	}
	return [...path].reverse();
}

// The messages from the root to `leafId` (root first) without their content,
// or an empty array if the message does not exist.
export function getMessagePath(db: Db, leafId: string): MessagePathNode[] {
	// UNION (not UNION ALL) ends the recursion at a cycle.
	const rows = db
		.select({
			id: messages.id,
			conversationId: messages.conversationId,
			parentId: messages.parentId,
			role: messages.role,
			generationId: messages.generationId,
			aside: messages.aside,
		})
		.from(messages)
		.where(
			sql`${messages.id} in (
				with recursive path(id, parent_id) as (
					select id, parent_id from messages where id = ${leafId}
					union
					select m.id, m.parent_id
					from messages m join path p on m.id = p.parent_id
				)
				select id from path
			)`,
		)
		.all();
	return pathInTree(new Map(rows.map((row) => [row.id, row])), leafId);
}

// Whether the message or one of its ancestors is the root of an aside.
export function hasAsideAncestor(db: Db, messageId: string): boolean {
	return getMessagePath(db, messageId).some((m) => m.aside !== null);
}

// Reads the tree of a conversation, for looking up several paths in it.
export function readMessageTree(
	db: Db,
	conversationId: string,
): Map<string, Pick<Message, "id" | "parentId" | "aside">> {
	const rows = db
		.select({
			id: messages.id,
			parentId: messages.parentId,
			aside: messages.aside,
		})
		.from(messages)
		.where(eq(messages.conversationId, conversationId))
		.all();
	return new Map(rows.map((row) => [row.id, row]));
}
