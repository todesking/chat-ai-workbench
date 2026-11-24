import type { QueryClient } from "@tanstack/react-query";
import { apiCall, client } from "./api.ts";
import type {
	ConversationDetail,
	PostMessagesBody,
	PostMessagesResult,
} from "./api-types.ts";
import { queryKeys } from "./queries.ts";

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

// Editing adds a sibling of the original message under the same parent.
export function editMessageBody(
	original: { parentId: string | null },
	text: string,
): PostMessagesBody {
	return userMessageBody(original.parentId, text);
}

// Regenerating adds a sibling of the assistant message: a new generation
// after the same user message, without a new node.
export function regenerateBody(
	assistant: { parentId: string },
	generate: GenerateRequest = {},
): PostMessagesBody {
	return { parentId: assistant.parentId, generate };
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

function activeLeafAfter(result: PostMessagesResult): string | undefined {
	return result.generation?.assistantMessageId ?? result.messages.at(-1)?.id;
}

// Adds the created messages to the cached conversation so the streaming
// reply shows up without waiting for a refetch.
export function addPostedMessages(
	queryClient: QueryClient,
	conversationId: string,
	result: PostMessagesResult,
) {
	queryClient.setQueryData<ConversationDetail>(
		queryKeys.conversation(conversationId),
		(old) => {
			if (old === undefined) return old;
			const known = new Set(old.messages.map((m) => m.id));
			return {
				...old,
				activeLeafId: activeLeafAfter(result) ?? old.activeLeafId,
				messages: [
					...old.messages,
					...result.messages.filter((m) => !known.has(m.id)),
				],
			};
		},
	);
}

export function seedConversation(
	queryClient: QueryClient,
	conversation: Omit<ConversationDetail, "messages">,
	result: PostMessagesResult,
) {
	queryClient.setQueryData<ConversationDetail>(
		queryKeys.conversation(conversation.id),
		{
			...conversation,
			activeLeafId: activeLeafAfter(result) ?? conversation.activeLeafId,
			messages: result.messages,
		},
	);
}
