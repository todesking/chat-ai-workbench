import type { ImportConversationBody } from "@caw/shared";
import type { AppEventPublisher } from "../app-event-bus.ts";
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
import type { Conversation, Message } from "../db/schema.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import type { GenerationConfigSource } from "../generation/types.ts";
import {
	type ImportedConversation,
	importConversation,
} from "./conversation-import.ts";
import { MessageError } from "./errors.ts";
import { type PostMessagesInput, prepareMessages } from "./prepare-messages.ts";
import type { UnusedBlobs } from "./unused-blobs.ts";

export type ConversationsOptions = {
	db: Db;
	events: AppEventPublisher;
	config: GenerationConfigSource;
	runner: Pick<
		GenerationRunner,
		"checkOpen" | "startReply" | "stopConversations" | "forget"
	>;
	unusedBlobs: UnusedBlobs;
	now?: () => number;
};

export type PostMessagesResult = {
	messages: Message[];
	generation?: { id: string; assistantMessageId: string };
};

// The changes of conversations, each reported once it has been written. They
// throw what the functions they call throw, and then report nothing.
export class Conversations {
	readonly #db: Db;
	readonly #events: AppEventPublisher;
	readonly #config: GenerationConfigSource;
	readonly #runner: ConversationsOptions["runner"];
	readonly #unusedBlobs: UnusedBlobs;
	readonly #now: () => number;

	constructor(options: ConversationsOptions) {
		this.#db = options.db;
		this.#events = options.events;
		this.#config = options.config;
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

	// Adds the message and/or creates the generation in one transaction, then
	// starts the generation in the background.
	postMessages(input: PostMessagesInput): PostMessagesResult {
		if (input.message === undefined && input.generate === undefined) {
			throw new MessageError(
				"empty_request",
				"Either message or generate is required",
			);
		}
		if (input.generate !== undefined) this.#runner.checkOpen();
		const now = this.#now();
		const { messages, generation: reply } = prepareMessages(
			this.#db,
			this.#config.getConfig(),
			input,
			now,
		);
		if (reply === undefined) {
			this.#changed(input.conversationId);
			return { messages };
		}
		const { generation, assistant } = reply;
		this.#runner.startReply(generation, assistant.id);
		this.#changed(input.conversationId);
		return {
			messages,
			generation: { id: generation.id, assistantMessageId: assistant.id },
		};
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
