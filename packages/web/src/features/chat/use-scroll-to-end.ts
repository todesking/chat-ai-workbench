import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
	isAtEnd,
	messageOffset,
	placeMessage,
	type ThreadPosition,
} from "./thread-position.ts";

// Input in the thread that ends following its size changes when nothing is
// being generated, so that what the user opens or types does not move the
// thread.
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

type Anchor = {
	messageId: string;
	// Without one, the message's start is kept below the thread's header.
	offset?: number;
	// Whether it is kept when the refetch of an opened conversation adds
	// messages: a place asked for, rather than the latest reply.
	outlastsRefetch: boolean;
};

type Follow = {
	scroller: HTMLElement | null;
	// Whether to keep the thread at its end as its content grows.
	pinned: boolean;
	// A restored or initial position or a search hit to keep as the content
	// changes size, until the user's next input in the thread or something else
	// scrolls it.
	anchor: Anchor | null;
	// Whether the thread may still take its initial position: until the
	// user's first input in it, or a restored position.
	opening: boolean;
	// Whether the messages have been up to date since the thread was opened.
	fresh: boolean;
	// The scroll position last seen, to tell a move up from content growing.
	lastTop: number;
	// What `scrolledByOthers` compares with: the heights last seen, and how far
	// the anchored message was from the top.
	lastViewHeight: number;
	lastContentHeight: number;
	lastOffset: number | undefined;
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

// The threads by their scrolling element.
const follows = new WeakMap<HTMLElement, Follow>();

function look(follow: Follow, scroller: HTMLElement): void {
	follow.lastTop = scroller.scrollTop;
	follow.lastViewHeight = scroller.clientHeight;
	follow.lastContentHeight = scroller.scrollHeight;
	follow.lastOffset =
		follow.anchor === null
			? undefined
			: messageOffset(scroller, follow.anchor.messageId);
}

// Whether something else than this module has scrolled a thread whose position
// is kept: the browser to a text found or linked to, or a screen reader. The
// browser also adjusts `scrollTop` as sizes change, to keep what is in view in
// place (scroll anchoring) or as the content becomes too short. That moves the
// message by no more than the content has grown or shrunk, or down with the
// thread at its end; when the view's height changes, nothing is concluded.
function scrolledByOthers(follow: Follow, scroller: HTMLElement): boolean {
	if (
		follow.anchor === null ||
		follow.lastOffset === undefined ||
		Math.abs(scroller.scrollTop - follow.lastTop) <= 1 ||
		scroller.clientHeight !== follow.lastViewHeight
	) {
		return false;
	}
	const offset = messageOffset(scroller, follow.anchor.messageId);
	if (offset === undefined) return false;
	const moved = offset - follow.lastOffset;
	if (moved > 0 && isAtEnd(scroller)) return false;
	const resized = Math.abs(scroller.scrollHeight - follow.lastContentHeight);
	return Math.abs(moved) > resized + 1;
}

// Being at the end pins the thread; moving up away from it (the user
// scrolling, or a scroll to a message) unpins it. Content growing below
// leaves the position as it is, so it changes nothing.
//
// To be called before moving the thread too, not only on `scroll` events: they
// arrive a frame late, when the content may have changed again.
function track(follow: Follow, scroller: HTMLElement): void {
	if (scrolledByOthers(follow, scroller)) {
		follow.anchor = null;
		follow.opening = false;
	}
	if (isAtEnd(scroller)) {
		follow.pinned = true;
	} else if (scroller.scrollTop < follow.lastTop - 1) {
		follow.pinned = false;
	}
	look(follow, scroller);
}

function scrollToEnd(follow: Follow, scroller: HTMLElement): void {
	scroller.scrollTop = scroller.scrollHeight;
	follow.pinned = true;
	follow.anchor = null;
	look(follow, scroller);
}

// Puts the anchored message in place, or goes to the end when it is no longer
// shown (another branch).
function holdAnchor(follow: Follow, scroller: HTMLElement, anchor: Anchor) {
	if (!placeMessage(scroller, anchor.messageId, anchor.offset)) {
		scrollToEnd(follow, scroller);
		return;
	}
	follow.anchor = anchor;
	follow.pinned = isAtEnd(scroller);
	look(follow, scroller);
}

// Keeps the start of a message that the page has just scrolled to in place, in
// the thread it is in (if that scrolls), like a restored position.
export function keepMessageInPlace(article: HTMLElement): void {
	const scroller = scrollParent(article);
	const follow = scroller === null ? undefined : follows.get(scroller);
	const messageId = article.dataset.messageId;
	if (scroller === null || follow === undefined || messageId === undefined) {
		return;
	}
	holdAnchor(follow, scroller, { messageId, outlastsRefetch: true });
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
// content changes size, until the user's next input, a scroll by something
// else (such as the browser's search in the page) or new messages.
//
// `openAt`, a message, has its start shown and kept in the same way instead
// of the end when the thread is opened. Another one given before the user's
// first input in the thread takes its place.
//
// `created`, a new thread that has taken the place of the one shown, is
// scrolled to its end as when messages are added: it may have as many.
//
// Until the messages are `fresh` for the first time, as a cached conversation
// may miss the latest ones, new messages leave a restored position or a search
// hit being kept.
export function useScrollToEnd(
	messageCount: number,
	contentVersion: unknown,
	generating: boolean,
	fresh: boolean,
	restore?: ThreadPosition,
	openAt?: string,
	created?: string,
) {
	const end = useRef<HTMLDivElement | null>(null);
	const follow = useRef<Follow>({
		scroller: null,
		pinned: true,
		anchor: null,
		opening: true,
		fresh: false,
		lastTop: 0,
		lastViewHeight: 0,
		lastContentHeight: 0,
		lastOffset: undefined,
		generating,
		settling: true,
	});
	const lastCount = useRef(0);
	const lastCreated = useRef<string | undefined>(undefined);
	const restored = useRef<ThreadPosition | undefined>(undefined);
	const openedAt = useRef<string | undefined>(undefined);

	const endRef = useCallback((element: HTMLDivElement | null) => {
		end.current = element;
		const scroller = element === null ? null : scrollParent(element);
		if (scroller === null) return;
		const state = follow.current;
		state.scroller = scroller;
		follows.set(scroller, state);
		look(state, scroller);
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
			follows.delete(scroller);
			if (state.scroller === scroller) state.scroller = null;
			end.current = null;
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: contentVersion only triggers the effect
	useLayoutEffect(() => {
		const replaced = created !== undefined && created !== lastCreated.current;
		if (replaced) lastCreated.current = created;
		const added = messageCount !== lastCount.current || replaced;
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
		track(state, scroller);
		if (restore !== undefined && restore !== restored.current) {
			restored.current = restore;
			state.opening = false;
			if (restore.atEnd) {
				scrollToEnd(state, scroller);
			} else {
				holdAnchor(state, scroller, {
					messageId: restore.messageId,
					offset: restore.offset,
					outlastsRefetch: true,
				});
			}
			return;
		}
		if (state.opening && openAt !== undefined && openAt !== openedAt.current) {
			openedAt.current = openAt;
			holdAnchor(state, scroller, {
				messageId: openAt,
				outlastsRefetch: false,
			});
			return;
		}
		const { anchor } = state;
		if (
			anchor !== null &&
			(!added || (anchor.outlastsRefetch && !state.fresh))
		) {
			holdAnchor(state, scroller, anchor);
		} else if (added || state.pinned) {
			scrollToEnd(state, scroller);
		}
	}, [messageCount, contentVersion, generating, restore, openAt, created]);

	// After the effect above, as the messages a refetch adds come with its end.
	useLayoutEffect(() => {
		if (fresh) follow.current.fresh = true;
	}, [fresh]);

	const release = useCallback(() => {
		const state = follow.current;
		state.pinned = false;
		state.anchor = null;
		state.opening = false;
		state.settling = false;
	}, []);

	return useMemo(() => ({ ref: endRef, release }), [endRef, release]);
}
