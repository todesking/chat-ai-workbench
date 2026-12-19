import { useRouter, useRouterState } from "@tanstack/react-router";
import { type RefObject, useEffect, useMemo } from "react";
import { historyKey } from "../layout/use-main-scroll-restoration.ts";
import { readThreadPosition, type ThreadPosition } from "./thread-position.ts";

type SavedPosition = { conversationId: string; position: ThreadPosition };

// The thread's position when each history entry was left, kept in memory
// only (after a reload, a conversation opens at its end).
const savedPositions = new Map<string, SavedPosition>();

// Records where the conversation's main thread (`thread`, its scrolling
// element) was when its history entry is left, and gives the position
// recorded for the current entry: there is one only when coming back to an
// entry (back link, browser back or forward), as new navigations make new
// entries. Positions are recorded at the start of the navigation, while the
// page still shows the entry being left.
export function useThreadScrollRestoration(
	conversationId: string,
	thread: RefObject<HTMLElement | null>,
): ThreadPosition | undefined {
	const router = useRouter();
	const entry = useRouterState({
		select: (state) => historyKey(state.location),
	});

	useEffect(
		() =>
			router.subscribe("onBeforeLoad", (event) => {
				if (event.fromLocation === undefined || thread.current === null) {
					return;
				}
				savedPositions.set(historyKey(event.fromLocation), {
					conversationId,
					position: readThreadPosition(thread.current),
				});
			}),
		[router, conversationId, thread],
	);

	// The location changes before the page of the next entry replaces this
	// one, so a position recorded on another conversation's page is ignored.
	return useMemo(() => {
		const saved = savedPositions.get(entry);
		return saved?.conversationId === conversationId
			? saved.position
			: undefined;
	}, [entry, conversationId]);
}
