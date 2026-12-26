import type {
	Config,
	MessageAside,
	MessageContent,
	MessageRole,
} from "@caw/shared";
import {
	markConversationSeen,
	requireConversation,
	updateConversation,
} from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import { hasAsideAncestor } from "../db/message-tree.ts";
import { addMessage, getMessage, getMessageStatus } from "../db/messages.ts";
import type { Generation, Message } from "../db/schema.ts";
import { GenerationRequestError } from "../generation/errors.ts";
import { createGenerationRecord } from "../generation/prepare.ts";
import {
	resolveGenerationSettings,
	type SettingsRequest,
} from "../settings-resolution.ts";
import {
	checkBlobReferences,
	checkSourceParts,
	validateAside,
} from "./message-checks.ts";

export type PostMessagesInput = {
	conversationId: string;
	// Where the new node goes; null: a new root.
	parentId: string | null;
	// `aside` makes the message the root of an aside (a user message under an
	// assistant message). Nothing added inside an aside moves the active leaf.
	message?: {
		role: MessageRole;
		content: MessageContent;
		aside?: MessageAside | null;
	};
	generate?: SettingsRequest;
};

export type PreparedMessages = {
	messages: Message[];
	generation?: { generation: Generation; assistant: Message };
};

// Adds the message and/or creates the reply generation with its streaming
// assistant message, in one transaction.
export function prepareMessages(
	db: Db,
	config: Config,
	input: PostMessagesInput,
	now: number,
): PreparedMessages {
	const { conversationId, parentId } = input;
	return db.transaction(() => {
		requireConversation(db, conversationId);
		markConversationSeen(db, conversationId, now);
		const parent = parentId === null ? undefined : getMessage(db, parentId);
		if (parent !== undefined && getMessageStatus(db, parent) === "running") {
			throw new GenerationRequestError(
				"parent_streaming",
				`Message ${parent.id} is still being generated`,
			);
		}
		const created: Message[] = [];
		if (input.message !== undefined) {
			checkBlobReferences(db, input.message.content);
			checkSourceParts(input.message);
		}
		const message =
			input.message === undefined
				? undefined
				: addMessage(db, {
						conversationId,
						parentId,
						role: input.message.role,
						content: input.message.content,
						aside: validateAside(input.message, parentId, parent?.role),
						now,
					});
		if (message !== undefined) created.push(message);
		// The active leaf stays on the main thread.
		const moveActiveLeaf = (id: string) => {
			if (!hasAsideAncestor(db, id)) {
				updateConversation(db, conversationId, { activeLeafId: id });
			}
		};
		if (input.generate === undefined) {
			if (message !== undefined) moveActiveLeaf(message.id);
			return { messages: created };
		}

		const previous =
			message ?? (parentId === null ? undefined : getMessage(db, parentId));
		if (
			parentId !== null &&
			(previous === undefined || previous.conversationId !== conversationId)
		) {
			throw new RepositoryError(
				"invalid_reference",
				`parent ${parentId} does not belong to conversation ${conversationId}`,
			);
		}
		if (previous?.role !== "user") {
			throw new GenerationRequestError(
				"invalid_generation_position",
				previous === undefined
					? "Cannot generate at the root: the generation must follow a user message"
					: `Cannot generate after ${previous.role} message ${previous.id}: the generation must follow a user message`,
			);
		}
		const settings = resolveGenerationSettings(
			{ db, config },
			conversationId,
			previous.id,
			input.generate,
		);
		const generation = createGenerationRecord(db, config, {
			conversationId,
			purpose: "reply",
			settings,
			lastMessageId: previous.id,
			now,
		});
		const assistant = addMessage(db, {
			conversationId,
			parentId: previous.id,
			role: "assistant",
			content: [],
			generationId: generation.id,
			now,
		});
		created.push(assistant);
		moveActiveLeaf(assistant.id);
		return { messages: created, generation: { generation, assistant } };
	});
}
