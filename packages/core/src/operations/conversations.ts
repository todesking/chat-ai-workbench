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
import { checkPurgeable, purgeConversation } from "../db/purge.ts";
import type { Conversation } from "../db/schema.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import type { UnusedBlobs } from "./unused-blobs.ts";

export type ConversationsOptions = {
	db: Db;
	events: AppEventPublisher;
	runner: Pick<GenerationRunner, "stopConversations" | "forget">;
	unusedBlobs: UnusedBlobs;
	now?: () => number;
};

// The changes of conversations, each reported once it has been written. They
// throw what the functions they call throw, and then report nothing.
export class Conversations {
	readonly #db: Db;
	readonly #events: AppEventPublisher;
	readonly #runner: ConversationsOptions["runner"];
	readonly #unusedBlobs: UnusedBlobs;
	readonly #now: () => number;

	constructor(options: ConversationsOptions) {
		this.#db = options.db;
		this.#events = options.events;
		this.#runner = options.runner;
		this.#unusedBlobs = options.unusedBlobs;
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

	// Deletes a conversation in the trash with everything recorded in it. Its
	// running generations are aborted and finalized first. Then the blobs it
	// alone used are deleted, once no generation runs (not awaited). Throws
	// RepositoryError: not_found, not_deleted (before aborting anything).
	purge(id: string): Promise<void> {
		return this.#runner.stopConversations(
			() => {
				checkPurgeable(this.#db, id);
				return [id];
			},
			() => {
				this.#runner.forget(purgeConversation(this.#db, id));
				this.#changed(id);
				void this.#unusedBlobs.delete();
			},
		);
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
