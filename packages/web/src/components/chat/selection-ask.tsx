import { MESSAGE_ASIDE_QUOTE_MAX_LENGTH } from "@caw/core/shared";
import { MessageSquareQuote } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { quoteOfRange } from "../markdown/source-selection.ts";
import { Button } from "../ui/button.tsx";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover.tsx";
import { useAsideOpener } from "./aside-opener.ts";

type Anchor = {
	getBoundingClientRect: () => DOMRect;
	// Lets the popover follow the scrolling containers of the selection.
	contextElement: Element;
};

type Target = {
	messageId: string;
	quote: string;
	anchor: Anchor;
	// Where the selection was extended to (the end of a forward selection).
	side: "top" | "bottom";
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

	const backward =
		selection.focusNode === range.startContainer &&
		selection.focusOffset === range.startOffset;
	const live = range.cloneRange();
	const root = found.root;
	return {
		messageId,
		quote: found.quote,
		side: backward ? "top" : "bottom",
		anchor: {
			contextElement: root,
			getBoundingClientRect: () => {
				// Not implemented by jsdom.
				if (typeof live.getClientRects !== "function") {
					return root.getBoundingClientRect();
				}
				const rects = live.getClientRects();
				const rect = rects.item(backward ? 0 : rects.length - 1);
				return rect ?? live.getBoundingClientRect();
			},
		},
	};
}

function formatCount(count: number): string {
	return count.toLocaleString("en-US");
}

// The "Ask" button shown next to a selection in a reply. It opens a new aside
// about the selected Markdown source.
export function SelectionAsk() {
	const openAside = useAsideOpener();
	const [target, setTarget] = useState<Target | null>(null);
	const contentRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		// True while a pointer is pressed, so that a selection being dragged
		// out is not interrupted by the button; it is shown on release.
		let selecting = false;
		const update = () => setTarget(selectionTarget(document.getSelection()));
		const onSelectionChange = () => {
			if (!selecting) update();
		};
		const onPointerDown = (event: PointerEvent) => {
			if (event.button !== 0) return;
			// Pressing the button itself must not hide it.
			if (
				event.target instanceof Node &&
				contentRef.current?.contains(event.target)
			) {
				return;
			}
			selecting = true;
			setTarget(null);
		};
		const onPointerEnd = () => {
			if (!selecting) return;
			selecting = false;
			update();
		};
		// Loaded lazily, so there may be a selection already.
		update();
		document.addEventListener("selectionchange", onSelectionChange);
		document.addEventListener("pointerdown", onPointerDown);
		// On the window, so that releasing outside of it is seen too.
		window.addEventListener("pointerup", onPointerEnd);
		window.addEventListener("pointercancel", onPointerEnd);
		window.addEventListener("blur", onPointerEnd);
		return () => {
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
					side={target.side}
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
