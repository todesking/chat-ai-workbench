import { useCallback, useLayoutEffect, useRef } from "react";

// How far from the very end the thread may be and still count as at its end
// (sub-pixel layout, a nudge of the wheel).
const END_SLACK_PX = 4;

type Follow = {
	scroller: HTMLElement | null;
	// Whether to keep the thread at its end as its content grows.
	pinned: boolean;
	// The scroll position last seen, to tell a move up from content growing.
	lastTop: number;
};

function scrollParent(element: HTMLElement): HTMLElement | null {
	for (let node = element.parentElement; node; node = node.parentElement) {
		const { overflowY } = getComputedStyle(node);
		if (overflowY === "auto" || overflowY === "scroll") return node;
	}
	return null;
}

// Being at the end pins the thread; moving up away from it (the user
// scrolling, or a scroll to a message) unpins it. Content growing below
// leaves the position as it is, so it changes nothing.
function track(follow: Follow, scroller: HTMLElement): void {
	const top = scroller.scrollTop;
	if (scroller.scrollHeight - top - scroller.clientHeight <= END_SLACK_PX) {
		follow.pinned = true;
	} else if (top < follow.lastTop - 1) {
		follow.pinned = false;
	}
	follow.lastTop = top;
}

function scrollToEnd(follow: Follow, scroller: HTMLElement): void {
	scroller.scrollTop = scroller.scrollHeight;
	follow.pinned = true;
	follow.lastTop = scroller.scrollTop;
}

// Scrolls the thread's scrolling ancestor to its very end when messages are
// added, and keeps it there while it is at its end: as content streams in
// and whenever the content changes size afterwards (code highlighting,
// images, the composer). The returned ref goes on an element at the end of
// the thread's messages.
export function useScrollToEnd(messageCount: number, contentVersion: unknown) {
	const end = useRef<HTMLDivElement | null>(null);
	const follow = useRef<Follow>({ scroller: null, pinned: true, lastTop: 0 });
	const lastCount = useRef(0);

	const endRef = useCallback((element: HTMLDivElement | null) => {
		end.current = element;
		const scroller = element === null ? null : scrollParent(element);
		if (scroller === null) return;
		const state = follow.current;
		state.scroller = scroller;
		state.lastTop = scroller.scrollTop;
		const onScroll = () => track(state, scroller);
		scroller.addEventListener("scroll", onScroll, { passive: true });
		const observer =
			typeof ResizeObserver === "undefined"
				? undefined
				: new ResizeObserver(() => {
						track(state, scroller);
						if (state.pinned) scrollToEnd(state, scroller);
					});
		observer?.observe(scroller);
		for (const child of scroller.children) observer?.observe(child);
		return () => {
			scroller.removeEventListener("scroll", onScroll);
			observer?.disconnect();
			if (state.scroller === scroller) state.scroller = null;
			end.current = null;
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: contentVersion only triggers the effect
	useLayoutEffect(() => {
		const added = messageCount !== lastCount.current;
		lastCount.current = messageCount;
		const state = follow.current;
		const scroller = state.scroller;
		if (scroller === null) {
			// Nothing scrolls (no layout): let the browser bring the end in.
			if (added || state.pinned) end.current?.scrollIntoView({ block: "end" });
			return;
		}
		track(state, scroller);
		if (added || state.pinned) scrollToEnd(state, scroller);
	}, [messageCount, contentVersion]);

	return endRef;
}
