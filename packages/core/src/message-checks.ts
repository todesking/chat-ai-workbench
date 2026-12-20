// The rules a message must follow to be stored, shared by posting messages
// and importing conversations.
import { hasBlob } from "./db/blobs.ts";
import type { Db } from "./db/database.ts";
import { RepositoryError } from "./db/errors.ts";
import { GenerationRequestError } from "./generation/errors.ts";
import type { MessageContent } from "./shared/content.ts";
import {
	type MessageAside,
	MessageAsideSchema,
	type MessageRole,
} from "./shared/conversation.ts";

type CheckedMessage = {
	role: MessageRole;
	content: MessageContent;
	aside?: MessageAside | null;
};

function blobHashes(content: MessageContent): string[] {
	return content.flatMap((part) => {
		if (part.type === "file") return [part.blobHash];
		if (part.type === "tool-result") {
			return [part.body?.blobHash, part.raw?.blobHash].filter(
				(hash) => hash !== undefined,
			);
		}
		return [];
	});
}

// Throws RepositoryError invalid_reference for a part referring to a blob
// that is not stored.
export function checkBlobReferences(db: Db, content: MessageContent): void {
	for (const hash of blobHashes(content)) {
		if (!hasBlob(db, hash)) {
			throw new RepositoryError("invalid_reference", `blob ${hash} not found`);
		}
	}
}

// Throws GenerationRequestError invalid_sources for source parts on a user
// message or two with the same sourceId.
export function checkSourceParts(message: CheckedMessage): void {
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

// Returns the message's valid aside mark, or throws GenerationRequestError
// invalid_aside. `parentRole` is undefined for an unknown parent, which is
// left to the caller.
export function validateAside(
	message: CheckedMessage,
	parentId: string | null,
	parentRole: MessageRole | undefined,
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
	if (parentId !== null && parentRole === undefined) return parsed.data;
	if (parentRole !== "assistant") {
		throw new GenerationRequestError(
			"invalid_aside",
			"An aside must follow an assistant message",
		);
	}
	return parsed.data;
}
