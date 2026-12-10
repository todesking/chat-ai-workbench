import { useRouterState } from "@tanstack/react-router";
import { useLayoutEffect, useRef } from "react";
import { historyKey } from "../layout/use-main-scroll-restoration.ts";

// How long a hit not rendered yet (such as one in the narrow screen's aside
// sheet, which mounts after the page) is waited for.
const HIT_WAIT_MS = 2000;

// The history entries whose hit was already scrolled to, so that coming back
// to one leaves the page where it would be instead of jumping again.
const scrolledEntries = new Set<string>();

function findMessage(id: string): HTMLElement | undefined {
	const articles = document.querySelectorAll<HTMLElement>(
		"article[data-message-id]",
	);
	return [...articles].find((article) => article.dataset.messageId === id);
}

// Scrolls to the message `hit` (on the main thread or in the aside pane) once
// the page is `ready`, when a navigation brings a new `hit`. Later renders
// with the same `hit` (posts, branch switches, which keep it in the URL) do
// not scroll again. Declared after `useScrollToEnd` so that its layout
// effect runs after the scroll to the end of the opened conversation.
export function useScrollToHit(hit: string | undefined, ready: boolean): void {
	const entry = useRouterState({
		select: (state) => historyKey(state.location),
	});
	const handled = useRef<string | undefined>(undefined);

	useLayoutEffect(() => {
		if (hit === undefined) {
			handled.current = undefined;
			return;
		}
		if (handled.current === hit || scrolledEntries.has(entry)) {
			handled.current = hit;
			scrolledEntries.add(entry);
			return;
		}
		if (!ready) return;
		const finish = () => {
			handled.current = hit;
			scrolledEntries.add(entry);
		};
		const scroll = () => {
			const message = findMessage(hit);
			if (message === undefined) return false;
			message.scrollIntoView({ block: "start" });
			finish();
			return true;
		};
		if (scroll()) return;
		const observer = new MutationObserver(() => {
			if (scroll()) stop();
		});
		const timer = setTimeout(() => {
			stop();
			finish();
		}, HIT_WAIT_MS);
		const stop = () => {
			observer.disconnect();
			clearTimeout(timer);
		};
		observer.observe(document.body, { childList: true, subtree: true });
		return stop;
	}, [hit, entry, ready]);
}
