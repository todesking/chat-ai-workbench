import type { FilePart, JsonObject, MessageAside } from "@caw/shared";
import type { QueryClient } from "@tanstack/react-query";
import { apiCall, client } from "../../api/client.ts";
import { queryKeys } from "../../api/queries.ts";
import type {
	ConversationDetail,
	GenerationSnapshot,
	PostMessagesBody,
	PostMessagesResult,
} from "../../api/types.ts";
import { isEmptyPatch } from "../settings/settings-patch.ts";
import { isInAside } from "./conversation-tree.ts";

export type GenerateRequest = NonNullable<PostMessagesBody["generate"]>;

// The `generate` member of a request carrying the changes.
export function generateRequest(patch: JsonObject): GenerateRequest {
	return isEmptyPatch(patch) ? {} : { patch };
}

// What the user sends: the text and the attached files.
export type MessageInput = {
	text: string;
	files?: readonly FilePart[];
};

// The attachments come before the text, which is left out when empty.
export function userContent({ text, files = [] }: MessageInput) {
	return [...files, ...(text === "" ? [] : [{ type: "text" as const, text }])];
}

export function userMessageBody(
	parentId: string | null,
	input: MessageInput,
	generate: GenerateRequest = {},
): PostMessagesBody {
	return {
		parentId,
		message: { role: "user", content: userContent(input) },
		generate,
	};
}

// Opens an aside: a user message marked with the quote it asks about,
// added under the reply the quote is from (`sourceId`).
export function asideRootBody(
	sourceId: string,
	quote: string,
	input: MessageInput,
	generate: GenerateRequest = {},
): PostMessagesBody {
	return {
		parentId: sourceId,
		message: {
			role: "user",
			content: userContent(input),
			aside: { quote },
		},
		generate,
	};
}

export const ASIDE_PROMPT = "ここについて詳しく説明して";

// The initial text of a new aside's composer: the quote as a Markdown block
// quote, then the default question.
export function asideComposerText(quote: string): string {
	const lines = quote.replace(/^(\r?\n)+|(\r?\n)+$/g, "").split(/\r?\n/);
	return `${lines.map((line) => `> ${line}`).join("\n")}\n\n${ASIDE_PROMPT}`;
}

// Editing adds a sibling of the original message under the same parent. An
// edited aside root stays an aside root with the same quote.
export function editMessageBody(
	original: { parentId: string | null; aside?: MessageAside | null },
	input: MessageInput,
): PostMessagesBody {
	const body = userMessageBody(original.parentId, input);
	if (original.aside == null || body.message === undefined) return body;
	return { ...body, message: { ...body.message, aside: original.aside } };
}

// The reply to generate again; `generationId` is null for a reply without a
// generation.
export type RegenerateTarget = {
	parentId: string;
	generationId: string | null;
};

// The same for "Regenerate with changes", which starts from the settings of the
// generation.
export type RegenerateChangesTarget = RegenerateTarget & {
	generationId: string;
};

// Regenerating adds a sibling of the assistant message: a new generation
// after the same user message, without a new node. It starts from the
// settings of the reply's generation, with the changes in `patch`.
export function regenerateBody(
	{ parentId, generationId }: RegenerateTarget,
	patch: JsonObject = {},
): PostMessagesBody {
	return {
		parentId,
		generate: {
			...(generationId === null
				? {}
				: { base: { type: "generation", generationId } }),
			...generateRequest(patch),
		},
	};
}

export function postMessages(conversationId: string, body: PostMessagesBody) {
	return apiCall(
		client.api.conversations[":id"].messages.$post({
			param: { id: conversationId },
			json: body,
		}),
	);
}

export function sendUserMessage(
	conversationId: string,
	parentId: string | null,
	input: MessageInput,
	generate: GenerateRequest = {},
) {
	return postMessages(
		conversationId,
		userMessageBody(parentId, input, generate),
	);
}

export function uploadBlob(file: File) {
	return apiCall(client.api.blobs.$post({ form: { file } }));
}

// Whether the server still has a blob. Anything but a clear no is a yes, and
// failing to ask rejects.
export async function blobExists(hash: string): Promise<boolean> {
	const response = await client.api.blobs[":hash"].$get(
		{ param: { hash } },
		// The browser may still have the blob in its cache.
		{ init: { method: "HEAD", cache: "no-store" } },
	);
	return response.status !== 404;
}

export function setActiveLeaf(conversationId: string, activeLeafId: string) {
	return apiCall(
		client.api.conversations[":id"].$patch({
			param: { id: conversationId },
			json: { activeLeafId },
		}),
	);
}

export function createConversation(projectId?: string) {
	return apiCall(
		client.api.conversations.$post({
			json: projectId === undefined ? {} : { projectId },
		}),
	);
}

export function fetchConversation(id: string) {
	return apiCall(client.api.conversations[":id"].$get({ param: { id } }));
}

export function abortGeneration(generationId: string) {
	return apiCall(
		client.api.generations[":id"].abort.$post({ param: { id: generationId } }),
	);
}

// What a post created, as far as the cached conversation is concerned.
type Posted = Pick<PostMessagesResult, "messages"> & {
	generation: Pick<GenerationSnapshot, "messageId"> | null;
};

// The leaf of the branch a post created: the new reply, or else the last
// message added.
export function leafAfterPost(result: Posted): string | undefined {
	return result.generation?.messageId ?? result.messages.at(-1)?.id;
}

// Adds the created messages to the cached conversation so the streaming
// reply shows up without waiting for a refetch. Like the server, it moves
// the active leaf unless the new leaf is in an aside, or `keepActiveLeaf`
// is set (a branch switch made later is still to reach the server).
export function addPostedMessages(
	queryClient: QueryClient,
	conversationId: string,
	result: Posted,
	{ keepActiveLeaf = false }: { keepActiveLeaf?: boolean } = {},
) {
	queryClient.setQueryData<ConversationDetail>(
		queryKeys.conversation(conversationId),
		(old) => {
			if (old === undefined) return old;
			const known = new Set(old.messages.map((m) => m.id));
			const messages = [
				...old.messages,
				...result.messages.filter((m) => !known.has(m.id)),
			];
			const leaf = leafAfterPost(result);
			const moves =
				!keepActiveLeaf &&
				leaf !== undefined &&
				!isInAside(new Map(messages.map((m) => [m.id, m])), leaf);
			return {
				...old,
				activeLeafId: moves ? leaf : old.activeLeafId,
				messages,
			};
		},
	);
}

export function seedConversation(
	queryClient: QueryClient,
	conversation: Omit<ConversationDetail, "messages">,
	result: Posted,
) {
	queryClient.setQueryData<ConversationDetail>(
		queryKeys.conversation(conversation.id),
		{
			...conversation,
			activeLeafId: leafAfterPost(result) ?? conversation.activeLeafId,
			messages: result.messages,
		},
	);
}
