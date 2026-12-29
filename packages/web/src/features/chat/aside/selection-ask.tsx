import { MESSAGE_ASIDE_QUOTE_MAX_LENGTH } from "@caw/shared";
import { MessageSquareQuote } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { quoteOfRange } from "../../../components/markdown/source-selection.ts";
import { Button } from "../../../components/ui/button.tsx";
import {
	Popover,
	PopoverAnchor,
	PopoverContent,
} from "../../../components/ui/popover.tsx";
import { useAsideOpener } from "./aside-opener.ts";
import { clearSelectionOnTap } from "./clear-selection-on-tap.ts";

// How long the selection has to stay the same to be taken as finished while a
// touch seems to be pressed.
const SETTLED_MS = 300;
// The same for a touch that has not changed it: longer than a long press takes
// to select.
const UNCHANGED_MS = 1000;

type Anchor = {
	getBoundingClientRect: () => DOMRect;
	// Lets the popover follow the scrolling containers of the selection.
	contextElement: Element;
};

type Target = {
	messageId: string;
	quote: string;
	anchor: Anchor;
};

// A selection that can be asked about: within the text of one reply rendered
// with source positions (replies that are not being generated).
function selectionTarget(selection: Selection | null): Target | null {
	if (selection === null || selection.rangeCount === 0) return null;
	if (selection.isCollapsed) return null;
	const range = selection.getRangeAt(0);
	const found = quoteOfRange(range);
	if (found === null) return null;
	const messageId = found.root
		.closest("article[data-message-id]")
		?.getAttribute("data-message-id");
	if (messageId == null) return null;

	const live = range.cloneRange();
	const root = found.root;
	return {
		messageId,
		quote: found.quote,
		anchor: {
			contextElement: root,
			getBoundingClientRect: () => {
				// Not implemented by jsdom.
				if (typeof live.getClientRects !== "function") {
					return root.getBoundingClientRect();
				}
				const rects = live.getClientRects();
				// The first line, so that the button sits above the selection
				// whichever way it was extended (the OS menu may be below it).
				const rect = rects.item(0);
				return rect ?? live.getBoundingClientRect();
			},
		},
	};
}

function formatCount(count: number): string {
	return count.toLocaleString("en-US");
}

// The "Ask" button shown next to a selection in a reply. It starts a new
// aside about the selected Markdown source. Not lazy-loaded: a load finishing
// during a drag would show the button in the middle of it.
export function SelectionAsk() {
	const openAside = useAsideOpener();
	const [target, setTarget] = useState<Target | null>(null);
	const contentRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		// True while a pointer is pressed, so that a selection being dragged
		// out is not interrupted by the button; it is shown on release.
		let selecting = false;
		// Safari on iOS may tell nothing of the end of a touch that selects, so
		// the button is then also shown once the selection has settled.
		let touching = false;
		let settling: number | undefined;
		const update = () => setTarget(selectionTarget(document.getSelection()));
		const updateAfter = (delay: number) => {
			window.clearTimeout(settling);
			settling = window.setTimeout(update, delay);
		};
		const endSelecting = () => {
			selecting = false;
			window.clearTimeout(settling);
		};
		const isInContent = (target: EventTarget | null) =>
			target instanceof Node && contentRef.current?.contains(target) === true;
		const onSelectionChange = () => {
			if (!selecting) {
				update();
			} else if (touching) {
				setTarget(null);
				updateAfter(SETTLED_MS);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			if (event.button !== 0) return;
			endSelecting();
			// Pressing the button itself must not hide it.
			if (isInContent(event.target)) return;
			selecting = true;
			touching = event.pointerType === "touch";
			setTarget(null);
			if (touching) updateAfter(UNCHANGED_MS);
		};
		const onPointerEnd = () => {
			if (!selecting) return;
			endSelecting();
			update();
		};
		// There may be a selection already.
		update();
		document.addEventListener("selectionchange", onSelectionChange);
		document.addEventListener("pointerdown", onPointerDown);
		// On the window, so that releasing outside of it is seen too.
		window.addEventListener("pointerup", onPointerEnd);
		window.addEventListener("pointercancel", onPointerEnd);
		window.addEventListener("blur", onPointerEnd);
		const stopClearing = clearSelectionOnTap(isInContent);
		return () => {
			stopClearing();
			window.clearTimeout(settling);
			document.removeEventListener("selectionchange", onSelectionChange);
			document.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("pointerup", onPointerEnd);
			window.removeEventListener("pointercancel", onPointerEnd);
			window.removeEventListener("blur", onPointerEnd);
		};
	}, []);

	const anchorRef = useMemo(
		() => ({ current: target?.anchor ?? null }),
		[target],
	);

	if (openAside === null) return null;
	const tooLong =
		target !== null && target.quote.length > MESSAGE_ASIDE_QUOTE_MAX_LENGTH;

	const ask = () => {
		if (target === null || tooLong) return;
		openAside(target.messageId, target.quote);
		document.getSelection()?.removeAllRanges();
		setTarget(null);
	};

	return (
		<Popover
			open={target !== null}
			onOpenChange={(open) => {
				if (!open) setTarget(null);
			}}
		>
			<PopoverAnchor virtualRef={anchorRef} />
			{target !== null && (
				<PopoverContent
					ref={contentRef}
					side="top"
					aria-label="Ask about the selection"
					className="w-auto max-w-xs flex-row items-center gap-2 p-1"
					// Keeps the selection and the focus where they are.
					onOpenAutoFocus={(event) => event.preventDefault()}
					onCloseAutoFocus={(event) => event.preventDefault()}
					onMouseDown={(event) => event.preventDefault()}
				>
					<Button size="sm" disabled={tooLong} onClick={ask}>
						<MessageSquareQuote />
						Ask
					</Button>
					{tooLong && (
						<p className="pr-1 text-xs text-muted-foreground">
							{`Too long to ask about (${formatCount(target.quote.length)} / ${formatCount(MESSAGE_ASIDE_QUOTE_MAX_LENGTH)} characters)`}
						</p>
					)}
				</PopoverContent>
			)}
		</Popover>
	);
}
