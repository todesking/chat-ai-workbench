import { hasBlob } from "../db/blobs.ts";
import {
	getConversation,
	markConversationSeen,
	updateConversation,
} from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import { createGeneration } from "../db/generations.ts";
import {
	addMessage,
	getMessage,
	getMessageStatus,
	getPathToRoot,
	hasAsideAncestor,
} from "../db/messages.ts";
import type { Generation, Message } from "../db/schema.ts";
import { resolveGenerationSettings } from "../settings-resolution.ts";
import type { Config } from "../shared/config.ts";
import {
	type MessageAside,
	MessageAsideSchema,
} from "../shared/conversation.ts";
import type { ProviderSnapshot } from "../shared/generation.ts";
import type { GenerationSettings } from "../shared/settings.ts";
import { GenerationRequestError } from "./errors.ts";
import type { PostMessagesInput } from "./runner.ts";

export type PreparedMessages = {
	messages: Message[];
	generation?: { generation: Generation; assistant: Message };
};

function providerSnapshot(
	config: Config,
	providerName: string,
): ProviderSnapshot {
	const provider = config.providers[providerName];
	if (provider === undefined) {
		throw new GenerationRequestError(
			"provider_not_found",
			`Provider ${providerName} not found`,
		);
	}
	return {
		...(provider.name === undefined ? {} : { name: provider.name }),
		type: provider.type,
		...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
	};
}

// Creates a generation whose input is the path from the root to
// `lastMessageId`.
export function createGenerationRecord(
	db: Db,
	config: Config,
	input: {
		conversationId: string;
		purpose: Generation["purpose"];
		settings: GenerationSettings;
		lastMessageId: string;
		now: number;
	},
): Generation {
	return createGeneration(db, {
		conversationId: input.conversationId,
		purpose: input.purpose,
		settings: input.settings,
		providerSnapshot: providerSnapshot(config, input.settings.provider),
		inputMessageIds: getPathToRoot(db, input.lastMessageId).map((m) => m.id),
		now: input.now,
	});
}

function validateAside(
	message: NonNullable<PostMessagesInput["message"]>,
	parentId: string | null,
	parent: Message | undefined,
): MessageAside | null {
	if (message.aside == null) return null;
	const parsed = MessageAsideSchema.safeParse(message.aside);
	if (!parsed.success) {
		throw new GenerationRequestError(
			"invalid_aside",
			`Invalid aside: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
		);
	}
	if (message.role !== "user") {
		throw new GenerationRequestError(
			"invalid_aside",
			"Only a user message can start an aside",
		);
	}
	// An unknown parent is left to addMessage (invalid_reference).
	if (parentId !== null && parent === undefined) return parsed.data;
	if (parent?.role !== "assistant") {
		throw new GenerationRequestError(
			"invalid_aside",
			"An aside must follow an assistant message",
		);
	}
	return parsed.data;
}

function checkFileParts(
	db: Db,
	content: NonNullable<PostMessagesInput["message"]>["content"],
): void {
	for (const part of content) {
		if (part.type === "file" && !hasBlob(db, part.blobHash)) {
			throw new RepositoryError(
				"invalid_reference",
				`blob ${part.blobHash} not found`,
			);
		}
	}
}

function checkSourceParts(
	message: NonNullable<PostMessagesInput["message"]>,
): void {
	const ids = new Set<string>();
	for (const part of message.content) {
		if (part.type !== "source") continue;
		if (message.role !== "assistant") {
			throw new GenerationRequestError(
				"invalid_sources",
				"Only an assistant message can have sources",
			);
		}
		if (ids.has(part.sourceId)) {
			throw new GenerationRequestError(
				"invalid_sources",
				`Duplicate source id ${part.sourceId}`,
			);
		}
		ids.add(part.sourceId);
	}
}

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
		if (getConversation(db, conversationId) === undefined) {
			throw new RepositoryError(
				"not_found",
				`conversation ${conversationId} not found`,
			);
		}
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
			checkFileParts(db, input.message.content);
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
						aside: validateAside(input.message, parentId, parent),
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
