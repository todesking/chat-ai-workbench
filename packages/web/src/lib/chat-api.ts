import type { MessageAside } from "@caw/core/shared";
import type { QueryClient } from "@tanstack/react-query";
import { apiCall, client } from "./api.ts";
import type {
	ConversationDetail,
	GenerationSnapshot,
	PostMessagesBody,
	PostMessagesResult,
} from "./api-types.ts";
import { isInAside } from "./conversation-tree.ts";
import {
	effectiveSettingsQuery,
	generationQuery,
	queryKeys,
} from "./queries.ts";
import { sameSettingsRequest } from "./settings-form.ts";

export type GenerateRequest = NonNullable<PostMessagesBody["generate"]>;

export function userMessageBody(
	parentId: string | null,
	text: string,
	generate: GenerateRequest = {},
): PostMessagesBody {
	return {
		parentId,
		message: { role: "user", content: [{ type: "text", text }] },
		generate,
	};
}

// Opens an aside: a user message marked with the quote it asks about,
// added under the reply the quote is from (`sourceId`).
export function asideRootBody(
	sourceId: string,
	quote: string,
	text: string,
	generate: GenerateRequest = {},
): PostMessagesBody {
	return {
		parentId: sourceId,
		message: {
			role: "user",
			content: [{ type: "text", text }],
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
	text: string,
): PostMessagesBody {
	const body = userMessageBody(original.parentId, text);
	if (original.aside == null || body.message === undefined) return body;
	return { ...body, message: { ...body.message, aside: original.aside } };
}

// Regenerating adds a sibling of the assistant message: a new generation
// after the same user message, without a new node.
export function regenerateBody(
	assistant: { parentId: string },
	generate: GenerateRequest = {},
): PostMessagesBody {
	return { parentId: assistant.parentId, generate };
}

// "Regenerate": the same settings as the reply's generation, sent as changes
// to the effective settings at its parent, which the server applies them to.
// A reply without a generation takes the effective settings as they are.
export async function sameSettingsRegenerateBody(
	queryClient: QueryClient,
	conversationId: string,
	assistant: { parentId: string; generation: { id: string } | null },
): Promise<PostMessagesBody> {
	if (assistant.generation === null) return regenerateBody(assistant);
	const [snapshot, base] = await Promise.all([
		// A generation's settings do not change once it is created.
		queryClient.fetchQuery({
			...generationQuery(assistant.generation.id),
			staleTime: Number.POSITIVE_INFINITY,
		}),
		queryClient.fetchQuery(
			effectiveSettingsQuery(conversationId, assistant.parentId),
		),
	]);
	const result = sameSettingsRequest(snapshot.settings, base.settings);
	if (!result.ok) throw new Error(result.error);
	return regenerateBody(assistant, result.generate);
}

// The parent is always explicit so that a concurrent change of the active
// leaf cannot move the message elsewhere.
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
	text: string,
	generate: GenerateRequest = {},
) {
	return postMessages(
		conversationId,
		userMessageBody(parentId, text, generate),
	);
}

export function setActiveLeaf(conversationId: string, activeLeafId: string) {
	return apiCall(
		client.api.conversations[":id"].$patch({
			param: { id: conversationId },
			json: { activeLeafId },
		}),
	);
}

export function createConversation() {
	return apiCall(client.api.conversations.$post({ json: {} }));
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
