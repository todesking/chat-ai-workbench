import { type HistoryState, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import type { Message } from "../../api/types.ts";

// The conversations started on this page, kept in memory only (after a reload,
// a conversation is opened like any other).
const startedConversations = new Set<string>();

// The state for navigating to a conversation just started, whose thread then
// follows its end as after any other message sent. It goes with the history
// entry, as the navigation may be refused to keep unsaved changes.
export function startedEntryState(conversationId: string): HistoryState {
	startedConversations.add(conversationId);
	return { startedConversationId: conversationId };
}

// The reply whose start a conversation just opened shows: the last message
// of the branch shown (`path`), if it is a reply. None when something else
// decides the position: a search hit on the branch, or the message just sent
// from a new conversation's composer. It may change until the data is
// `fresh`, as a cached conversation may miss the latest messages, and stays
// the same from then on.
export function useOpeningReply(
	path: readonly Message[],
	hitId: string | undefined,
	fresh: boolean,
): string | undefined {
	const sent = useRouterState({
		select: ({ location }) => {
			const started = location.state.startedConversationId;
			return started !== undefined && startedConversations.has(started);
		},
	});
	const [final, setFinal] = useState<{ id: string | undefined } | null>(null);
	if (final !== null) return final.id;

	const last = path.at(-1);
	const id =
		last?.role === "assistant" &&
		!sent &&
		!path.some((message) => message.id === hitId)
			? last.id
			: undefined;
	if (fresh) setFinal({ id });
	return id;
}
