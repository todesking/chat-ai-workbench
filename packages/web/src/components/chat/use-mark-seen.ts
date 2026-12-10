import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { apiCall, client } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";

// Records that the user saw the conversation (POST /seen), so that the list
// shows no unseen result for it: when the page opens, and when a reply ends
// while the page is visible (or once it becomes visible again).
export function useMarkSeen(conversationId: string, streaming: boolean) {
	const queryClient = useQueryClient();
	const { mutate } = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.conversations[":id"].seen.$post({ param: { id } })),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: queryKeys.conversationList }),
		meta: { suppressErrorToast: true },
	});

	useEffect(() => {
		mutate(conversationId);
	}, [conversationId, mutate]);

	const wasStreaming = useRef(streaming);
	const pending = useRef(false);
	useEffect(() => {
		if (wasStreaming.current && !streaming) {
			if (document.visibilityState === "visible") mutate(conversationId);
			else pending.current = true;
		}
		wasStreaming.current = streaming;
	}, [streaming, conversationId, mutate]);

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
