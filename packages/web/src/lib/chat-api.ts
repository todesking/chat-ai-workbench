import type { QueryClient } from "@tanstack/react-query";
import { apiCall, client } from "./api.ts";
import type {
	ConversationDetail,
	PostMessagesBody,
	PostMessagesResult,
} from "./api-types.ts";
import { queryKeys } from "./queries.ts";

export function userMessageBody(
	parentId: string | null,
	text: string,
): PostMessagesBody {
	return {
		parentId,
		message: { role: "user", content: [{ type: "text", text }] },
		generate: {},
	};
}

// The parent is always explicit so that a concurrent change of the active
// leaf cannot move the message elsewhere.
export function sendUserMessage(
	conversationId: string,
	parentId: string | null,
	text: string,
) {
	return apiCall(
		client.api.conversations[":id"].messages.$post({
			param: { id: conversationId },
			json: userMessageBody(parentId, text),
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
