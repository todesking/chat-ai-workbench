import { useQueries } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { conversationQuery } from "../api/queries.ts";
import type { ConversationDetail } from "../api/types.ts";
import { hasStreamingReply } from "../features/chat/conversation-status.ts";

// How long to wait for a title, whose generation may fail.
export const TITLE_WAIT_MS = 60_000;

function progress({ messages, title }: ConversationDetail) {
	if (hasStreamingReply(messages)) return "replying";
	return title === null ? "untitled" : "settled";
}

// Whether the open conversation has a reply running, or has had one end within
// TITLE_WAIT_MS and still has no title.
export function useAwaitsReplyOrTitle(): boolean {
	const id = useParams({
		strict: false,
		select: (params) => params.conversationId,
	});
	// Only reads what the conversation's page fetches.
	const [conversation] = useQueries({
		queries: (id === undefined ? [] : [id]).map((openId) => ({
			...conversationQuery(openId),
			enabled: false,
			select: progress,
		})),
	});
	const state = conversation?.data;
	const [repliedId, setRepliedId] = useState<string>();

	useEffect(() => {
		if (state === "replying") {
			setRepliedId(id);
			return;
		}
		// Only the conversation whose reply ended while it was open is waited for.
		setRepliedId((replied) => (replied === id ? replied : undefined));
		if (state !== "untitled") return;
		const timer = setTimeout(() => setRepliedId(undefined), TITLE_WAIT_MS);
		return () => clearTimeout(timer);
	}, [id, state]);

	return state === "replying" || (state === "untitled" && repliedId === id);
}
