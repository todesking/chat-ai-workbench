import { useQueryClient } from "@tanstack/react-query";
import { invalidateChanged } from "../../api/changed-queries.ts";
import type { PostMessagesBody, PostMessagesResult } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { addPostedMessages, postMessages } from "./chat-api.ts";
import type { ConversationQueue } from "./use-branch-switch.ts";

// Posts messages to a conversation in their turn, and adds what was created to
// the cached conversation before `onPosted`.
export function usePostMessages<TPost extends { body: PostMessagesBody }>(
	conversationId: string,
	queue: ConversationQueue,
	{
		failureTitle,
		onPosted,
	}: {
		// See `useAppMutation`.
		failureTitle: ((post: TPost) => string | null) | null;
		onPosted: (result: PostMessagesResult, post: TPost) => unknown;
	},
) {
	const queryClient = useQueryClient();
	return useAppMutation({
		scope: queue.scope,
		failureTitle,
		mutationFn: ({ body }: TPost) => postMessages(conversationId, body),
		onSuccess: async (result, post) => {
			addPostedMessages(queryClient, conversationId, result, {
				keepActiveLeaf: queue.switchPending(),
			});
			// Not the conversation itself: see `ConversationQueue`.
			void invalidateChanged(queryClient, {
				type: "conversation",
				id: conversationId,
				detail: false,
			});
			await onPosted(result, post);
		},
		onSettled: queue.onSettled,
	});
}
