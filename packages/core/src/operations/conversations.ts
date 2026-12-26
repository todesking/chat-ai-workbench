import type { ImportConversationBody } from "@caw/shared";
import type { AppEventPublisher } from "../app-event-bus.ts";
import {
	type ImportedConversation,
	importConversation,
} from "../conversation-import.ts";
import {
	type CreateConversationInput,
	createConversation,
	markConversationSeen,
	restoreConversation,
	softDeleteConversation,
	type UpdateConversationInput,
	updateConversation,
} from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import type { Conversation } from "../db/schema.ts";

export type ConversationsOptions = {
	db: Db;
	events: AppEventPublisher;
	now?: () => number;
};

// The changes of conversations, each reported once it has been written. They
// throw what the functions they call throw, and then report nothing.
export class Conversations {
	readonly #db: Db;
	readonly #events: AppEventPublisher;
	readonly #now: () => number;

	constructor(options: ConversationsOptions) {
		this.#db = options.db;
		this.#events = options.events;
		this.#now = options.now ?? Date.now;
	}

	create(input: Omit<CreateConversationInput, "now"> = {}): Conversation {
		const conversation = createConversation(this.#db, {
			...input,
			now: this.#now(),
		});
		this.#changed(conversation.id);
		return conversation;
	}

	import(body: ImportConversationBody): ImportedConversation {
		const imported = importConversation(this.#db, body, this.#now());
		const { id, projectId } = imported.conversation;
		this.#changed(id);
		if (projectId !== null)
			this.#events.publish({ type: "project", projectId });
		return imported;
	}

	update(id: string, input: UpdateConversationInput): Conversation {
		const conversation = updateConversation(this.#db, id, input);
		this.#changed(id);
		return conversation;
	}

	trash(id: string): Conversation {
		const conversation = softDeleteConversation(this.#db, id, this.#now());
		this.#changed(id);
		return conversation;
	}

	restore(id: string): Conversation {
		const conversation = restoreConversation(this.#db, id);
		this.#changed(id);
		return conversation;
	}

	// Throws RepositoryError not_found, also for a conversation in the trash.
	markSeen(id: string): void {
		if (!markConversationSeen(this.#db, id, this.#now())) {
			throw new RepositoryError("not_found", `conversation ${id} not found`);
		}
		this.#changed(id, false);
	}

	#changed(id: string, detail = true): void {
		this.#events.publish({ type: "conversation", id, detail });
	}
}
