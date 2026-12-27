import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import {
	conversationScope,
	queuedConversationChanges,
} from "../../api/app-event-refresh.ts";
import { queryKeys } from "../../api/queries.ts";
import type { ConversationDetail } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { setActiveLeaf } from "./chat-api.ts";

// How posts take their place in the queue of a conversation's changes.
//
// Branch switches and posts (of both threads) run one at a time in the order
// they were made, so that a PATCH of the active leaf cannot reach the server
// after a post made later and move the leaf back. A post must not fetch the
// conversation again itself: that would race with the posts and branch
// switches queued behind it.
export type ConversationQueue = {
	// The mutation scope that they all run in.
	scope: { id: string };
	// Whether a branch switch is queued, so that a post must not move the
	// cached active leaf.
	switchPending: () => boolean;
	// To be called when a post settles. Refetches once the last queued switch
	// or post settles after a switch, so that a refetch which raced with the
	// PATCH cannot leave a stale active leaf behind, and none started before a
	// queued post drops its messages.
	onSettled: () => void;
};

// Switches the main thread to another branch, shown before the server
// answers. `onSwitch` is called once it is shown.
export function useBranchSwitch(
	conversationId: string,
	{ onSwitch }: { onSwitch: () => void },
) {
	const queryClient = useQueryClient();
	const mutationKey = ["switch-branch", conversationId];
	// Whether a switch was made since the last refetch by `onSettled`.
	const switched = useRef(false);

	const queue: ConversationQueue = {
		scope: conversationScope(conversationId),
		switchPending: () => queryClient.isMutating({ mutationKey }) > 0,
		onSettled: () => {
			// The settling one is still counted.
			const pending = queuedConversationChanges(queryClient, conversationId);
			if (pending > 1 || !switched.current) return;
			switched.current = false;
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversation(conversationId),
			});
		},
	};

	const { mutate } = useAppMutation({
		mutationKey,
		scope: queue.scope,
		failureTitle: () => "Could not switch to the other version",
		mutationFn: (leafId: string) => setActiveLeaf(conversationId, leafId),
		onMutate: async (leafId) => {
			switched.current = true;
			const key = queryKeys.conversation(conversationId);
			await queryClient.cancelQueries({ queryKey: key });
			queryClient.setQueryData<ConversationDetail>(key, (old) =>
				old === undefined ? old : { ...old, activeLeafId: leafId },
			);
			onSwitch();
		},
		onSettled: queue.onSettled,
	});

	return { switchTo: (leafId: string) => mutate(leafId), queue };
}
