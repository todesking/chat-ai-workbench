import { and, eq } from "drizzle-orm";
import { uuidv7 } from "../uuid.ts";
import type { Db } from "./database.ts";
import {
	type Conversation,
	conversations,
	type Message,
	messages,
} from "./schema.ts";

export function findImportedConversation(
	db: Db,
	source: { service: string; id: string },
): string | undefined {
	return db
		.select({ id: conversations.id })
		.from(conversations)
		.where(
			and(
				eq(conversations.sourceService, source.service),
				eq(conversations.sourceId, source.id),
			),
		)
		.get()?.id;
}

export type CreateImportedConversationInput = {
	title: string | null;
	createdAt: number;
	updatedAt: number;
	seenAt: number;
	projectId: string | null;
	source: { service: string; id: string; updatedAt: number | null };
	// Parents before their children.
	messages: readonly Pick<
		Message,
		| "id"
		| "parentId"
		| "role"
		| "content"
		| "createdAt"
		| "aside"
		| "importedModel"
	>[];
	activeLeafId: string | null;
};

// Writes the conversation and its messages as given, in one transaction. The
// caller has checked them.
export function createImportedConversation(
	db: Db,
	input: CreateImportedConversationInput,
): Conversation {
	return db.transaction(() => {
		const { id } = db
			.insert(conversations)
			.values({
				id: uuidv7(input.createdAt),
				title: input.title,
				createdAt: input.createdAt,
				updatedAt: input.updatedAt,
				seenAt: input.seenAt,
				projectId: input.projectId,
				sourceService: input.source.service,
				sourceId: input.source.id,
				sourceUpdatedAt: input.source.updatedAt,
			})
			.returning({ id: conversations.id })
			.get();
		for (const message of input.messages) {
			db.insert(messages)
				.values({ ...message, conversationId: id })
				.run();
		}
		// Refers to a message, so it is set after them.
		return db
			.update(conversations)
			.set({ activeLeafId: input.activeLeafId })
			.where(eq(conversations.id, id))
			.returning()
			.get();
	});
}
