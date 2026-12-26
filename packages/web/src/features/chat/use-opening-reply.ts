import { type RegisteredRouter, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import type { Message } from "../../api/types.ts";
import { historyKey } from "../../lib/history-key.ts";

// The history entries made by sending the first message of a new
// conversation, kept in memory only (after a reload, the conversation is
// opened like any other).
const sentEntries = new Set<string>();

// Runs `navigate`, which goes to a conversation just started, whose thread then
// follows its end as after any other message sent. Only the entry of this
// navigation is marked, as it may be refused to keep unsaved changes. The mark
// is not in the location's state: the router would then take a link to the
// conversation for another location, and add an entry for it.
export function navigateAsSent(
	router: RegisteredRouter,
	navigate: () => void,
): void {
	// The blockers of a navigation are given its entry, and taken as it starts.
	const stop = router.history.block({
		enableBeforeUnload: false,
		blockerFn: ({ nextLocation }) => {
			sentEntries.add(historyKey(nextLocation));
			return false;
		},
	});
	navigate();
	stop();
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
		select: (state) => sentEntries.has(historyKey(state.location)),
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
