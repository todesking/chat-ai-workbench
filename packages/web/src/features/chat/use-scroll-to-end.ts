import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
	isAtEnd,
	placeMessage,
	type ThreadPosition,
} from "./thread-position.ts";

// Input in the thread that ends following its size changes when nothing is
// being generated, so that what the user opens or types does not move the
// thread.
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

// Without an offset, the message's start is kept below the thread's header.
type Anchor = { messageId: string; offset?: number };

type Follow = {
	scroller: HTMLElement | null;
	// Whether to keep the thread at its end as its content grows.
	pinned: boolean;
	// A restored or initial position to keep as the content changes size,
	// until the user's next input in the thread.
	anchor: Anchor | null;
	// Whether the thread may still take its initial position: until the
	// user's first input in it, or a restored position.
	opening: boolean;
	// The scroll position last seen, to tell a move up from content growing.
	lastTop: number;
	generating: boolean;
	// Whether size changes still come from the last change of the messages
	// (rendering that finishes later: Markdown, code highlighting, images)
	// rather than from the user's input.
	settling: boolean;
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
	if (isAtEnd(scroller)) {
		follow.pinned = true;
	} else if (top < follow.lastTop - 1) {
		follow.pinned = false;
	}
	follow.lastTop = top;
}

function scrollToEnd(follow: Follow, scroller: HTMLElement): void {
	scroller.scrollTop = scroller.scrollHeight;
	follow.pinned = true;
	follow.anchor = null;
	follow.lastTop = scroller.scrollTop;
}

// Puts the anchored message back in place, or goes to the end when it is
// no longer shown (another branch).
function holdAnchor(follow: Follow, scroller: HTMLElement, anchor: Anchor) {
	if (!placeMessage(scroller, anchor.messageId, anchor.offset)) {
		scrollToEnd(follow, scroller);
		return;
	}
	follow.pinned = isAtEnd(scroller);
	follow.lastTop = scroller.scrollTop;
}

// Scrolls the thread's scrolling ancestor to its very end when messages are
// added, and keeps it there while it is at its end: as content streams in,
// and as the content changes size while a reply is being generated or after
// the messages changed, until the user's next input in the thread (so that
// opening a collapsed part or typing in the composer leaves the thread where
// it is). The returned ref goes on an element at the end of the thread's
// messages.
//
// `release` stops following and drops a position being kept, for a scroll
// the page makes to show something in the thread (such as a table of
// contents entry): the thread follows again once it reaches its end.
//
// A `restore` position (coming back to a history entry) is applied instead
// of the first scroll to the end once the thread is rendered, and again
// whenever another one is given; a message position is then kept as the
// content changes size, until the user's next input or new messages.
//
// `openAt`, a message, has its start shown and kept in the same way instead
// of the end when the thread is opened. Another one given before the user's
// first input in the thread takes its place.
export function useScrollToEnd(
	messageCount: number,
	contentVersion: unknown,
	generating: boolean,
	restore?: ThreadPosition,
	openAt?: string,
) {
	const end = useRef<HTMLDivElement | null>(null);
	const follow = useRef<Follow>({
		scroller: null,
		pinned: true,
		anchor: null,
		opening: true,
		lastTop: 0,
		generating,
		settling: true,
	});
	const lastCount = useRef(0);
	const restored = useRef<ThreadPosition | undefined>(undefined);
	const openedAt = useRef<string | undefined>(undefined);

	const endRef = useCallback((element: HTMLDivElement | null) => {
		end.current = element;
		const scroller = element === null ? null : scrollParent(element);
		if (scroller === null) return;
		const state = follow.current;
		state.scroller = scroller;
		state.lastTop = scroller.scrollTop;
		state.settling = true;
		const onScroll = () => track(state, scroller);
		const onInput = () => {
			state.settling = false;
			state.anchor = null;
			state.opening = false;
		};
		scroller.addEventListener("scroll", onScroll, { passive: true });
		for (const type of INPUT_EVENTS) {
			scroller.addEventListener(type, onInput, {
				capture: true,
				passive: true,
			});
		}
		const observer =
			typeof ResizeObserver === "undefined"
				? undefined
				: new ResizeObserver(() => {
						track(state, scroller);
						if (state.anchor !== null) {
							holdAnchor(state, scroller, state.anchor);
						} else if (state.pinned && (state.generating || state.settling)) {
							scrollToEnd(state, scroller);
						}
					});
		observer?.observe(scroller);
		for (const child of scroller.children) observer?.observe(child);
		return () => {
			scroller.removeEventListener("scroll", onScroll);
			for (const type of INPUT_EVENTS) {
				scroller.removeEventListener(type, onInput, { capture: true });
			}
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
		state.generating = generating;
		state.settling = true;
		if (restore === undefined) restored.current = undefined;
		const scroller = state.scroller;
		if (scroller === null) {
			// Nothing scrolls (no layout): let the browser bring the end in.
			if (added || state.pinned) end.current?.scrollIntoView({ block: "end" });
			return;
		}
		if (restore !== undefined && restore !== restored.current) {
			restored.current = restore;
			state.opening = false;
			if (restore.atEnd) {
				scrollToEnd(state, scroller);
			} else {
				state.anchor = {
					messageId: restore.messageId,
					offset: restore.offset,
				};
				holdAnchor(state, scroller, state.anchor);
			}
			return;
		}
		if (state.opening && openAt !== undefined && openAt !== openedAt.current) {
			openedAt.current = openAt;
			state.anchor = { messageId: openAt };
			holdAnchor(state, scroller, state.anchor);
			return;
		}
		track(state, scroller);
		if (added) scrollToEnd(state, scroller);
		else if (state.anchor !== null) holdAnchor(state, scroller, state.anchor);
		else if (state.pinned) scrollToEnd(state, scroller);
	}, [messageCount, contentVersion, generating, restore, openAt]);

	const release = useCallback(() => {
		const state = follow.current;
		state.pinned = false;
		state.anchor = null;
		state.opening = false;
		state.settling = false;
	}, []);

	return useMemo(() => ({ ref: endRef, release }), [endRef, release]);
}
