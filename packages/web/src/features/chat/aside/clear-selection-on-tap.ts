const LONG_PRESS_MS = 500;
const TAP_SLOP_PX = 10;
// How far around the selected text the knobs of its handles reach.
const HANDLE_REACH_PX = 16;

type Press = {
	pointerId: number;
	x: number;
	y: number;
	timeStamp: number;
	selected: Range;
};

function selectedRange(): Range | null {
	const selection = document.getSelection();
	if (selection === null || selection.rangeCount === 0) return null;
	if (selection.isCollapsed) return null;
	return selection.getRangeAt(0).cloneRange();
}

function isSameRange(a: Range, b: Range): boolean {
	return (
		a.startContainer === b.startContainer &&
		a.startOffset === b.startOffset &&
		a.endContainer === b.endContainer &&
		a.endOffset === b.endOffset
	);
}

function isNearRange(range: Range, x: number, y: number): boolean {
	// Not implemented by jsdom.
	if (typeof range.getClientRects !== "function") return false;
	return Array.from(range.getClientRects()).some(
		(rect) =>
			x >= rect.left - HANDLE_REACH_PX &&
			x <= rect.right + HANDLE_REACH_PX &&
			y >= rect.top - HANDLE_REACH_PX &&
			y <= rect.bottom + HANDLE_REACH_PX,
	);
}

// Clears the selection when a touch taps away from it. Safari on iOS keeps the
// selection when the tap is a click that something listens for, and React
// listens on the whole app. Taps on what `keeps` accepts are left alone.
export function clearSelectionOnTap(
	keeps: (target: Node) => boolean,
): () => void {
	let press: Press | null = null;
	const onPointerDown = (event: PointerEvent) => {
		press = null;
		if (event.pointerType !== "touch" || !event.isPrimary) return;
		if (event.target instanceof Node && keeps(event.target)) return;
		const selected = selectedRange();
		if (selected === null) return;
		const { pointerId, clientX: x, clientY: y, timeStamp } = event;
		if (isNearRange(selected, x, y)) return;
		press = { pointerId, x, y, timeStamp, selected };
	};
	const onPointerUp = (event: PointerEvent) => {
		const from = press;
		press = null;
		if (from === null || event.pointerId !== from.pointerId) return;
		if (event.timeStamp - from.timeStamp >= LONG_PRESS_MS) return;
		const moved = Math.hypot(event.clientX - from.x, event.clientY - from.y);
		if (moved > TAP_SLOP_PX) return;
		// The browser may have selected something else (a double tap) already.
		const selected = selectedRange();
		if (selected === null || !isSameRange(selected, from.selected)) return;
		document.getSelection()?.removeAllRanges();
	};
	const onPointerCancel = () => {
		press = null;
	};
	document.addEventListener("pointerdown", onPointerDown);
	document.addEventListener("pointerup", onPointerUp);
	document.addEventListener("pointercancel", onPointerCancel);
	return () => {
		document.removeEventListener("pointerdown", onPointerDown);
		document.removeEventListener("pointerup", onPointerUp);
		document.removeEventListener("pointercancel", onPointerCancel);
	};
}
