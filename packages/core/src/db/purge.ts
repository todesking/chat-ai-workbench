import { eq, inArray, type SQL } from "drizzle-orm";
import { requireConversation } from "./conversations.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { listProjectConversationIds, requireProjectRow } from "./projects.ts";
import { conversations, generations, messages, projects } from "./schema.ts";

// Throws RepositoryError: not_found, or not_deleted when the conversation is
// not in the trash.
export function checkPurgeable(db: Db, id: string): void {
	if (requireConversation(db, id).deletedAt === null) {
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
		return deleteConversations(db, eq(conversations.id, id));
	});
}

// Throws RepositoryError: not_found, or not_deleted when the project is not
// in the trash.
export function checkProjectPurgeable(db: Db, id: string): void {
	if (requireProjectRow(db, id).deletedAt === null) {
		throw new RepositoryError(
			"not_deleted",
			`project ${id} is not in the trash`,
		);
	}
}

// Deletes a project in the trash with its documents and conversations (their
// messages, generations and search documents), see checkProjectPurgeable for
// the errors. Returns the ids of the deleted conversations and generations.
export function purgeProject(
	db: Db,
	id: string,
): { conversationIds: string[]; generationIds: string[] } {
	return db.transaction(() => {
		checkProjectPurgeable(db, id);
		const conversationIds = listProjectConversationIds(db, id);
		const generationIds = deleteConversations(
			db,
			eq(conversations.projectId, id),
		);
		db.delete(projects).where(eq(projects.id, id)).run();
		return { conversationIds, generationIds };
	});
}

// Deletes the conversations with everything recorded in them. Returns the ids
// of the deleted generations. Call it in a transaction.
function deleteConversations(db: Db, condition: SQL): string[] {
	const ids = db
		.select({ id: conversations.id })
		.from(conversations)
		.where(condition);
	const generationIds = db
		.select({ id: generations.id })
		.from(generations)
		.where(inArray(generations.conversationId, ids))
		.all()
		.map((row) => row.id);
	// Deleting a long chain of messages through the parent_id cascade exceeds
	// SQLite's trigger depth limit.
	db.update(messages)
		.set({ parentId: null })
		.where(inArray(messages.conversationId, ids))
		.run();
	db.delete(conversations).where(condition).run();
	return generationIds;
}
