import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { apiCall, client } from "../../lib/api.ts";
import type { ConversationDetail } from "../../lib/api-types.ts";
import { queryKeys } from "../../lib/queries.ts";

// Records that the user saw the conversation (POST /seen), so that the list
// shows no unseen result for it: when the page opens, and when the fetched
// conversation has no running reply left or gets an unseen result (of a reply
// that was never seen running) while the page is visible, or once it becomes
// visible again. `unseen` is undefined until the conversation is loaded.
export function useMarkSeen(
	conversationId: string,
	{ streaming, unseen }: { streaming: boolean; unseen: boolean | undefined },
) {
	const queryClient = useQueryClient();
	const { mutate } = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.conversations[":id"].seen.$post({ param: { id } })),
		// So that the next unseen result is noticed.
		onSuccess: (_result, id) =>
			queryClient.setQueryData<ConversationDetail>(
				queryKeys.conversation(id),
				(old) => (old === undefined ? old : { ...old, unseenResult: null }),
			),
		meta: { suppressErrorToast: true },
	});

	useEffect(() => {
		mutate(conversationId);
	}, [conversationId, mutate]);

	const previous = useRef({ streaming, unseen });
	const pending = useRef(false);
	useEffect(() => {
		const before = previous.current;
		const ended = before.streaming && !streaming;
		const appeared = before.unseen === false && unseen === true;
		if (ended || (appeared && !streaming)) {
			if (document.visibilityState === "visible") mutate(conversationId);
			else pending.current = true;
		}
		previous.current = { streaming, unseen };
	}, [streaming, unseen, conversationId, mutate]);

	useEffect(() => {
		const onChange = () => {
			if (document.visibilityState !== "visible" || !pending.current) return;
			pending.current = false;
			mutate(conversationId);
		};
		document.addEventListener("visibilitychange", onChange);
		return () => document.removeEventListener("visibilitychange", onChange);
	}, [conversationId, mutate]);
}
