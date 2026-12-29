import { readStored, writeStored } from "../lib/storage.ts";

// The width of the sidebar beside the page, in CSS pixels, kept in
// localStorage.

export const DEFAULT_SIDEBAR_WIDTH = 256;
export const MIN_SIDEBAR_WIDTH = 192;
export const MAX_SIDEBAR_WIDTH = 480;

const KEY = "caw:sidebar-width";

export function readSidebarWidth(): number {
	const width = Number(readStored("local", KEY));
	return width >= MIN_SIDEBAR_WIDTH && width <= MAX_SIDEBAR_WIDTH
		? width
		: DEFAULT_SIDEBAR_WIDTH;
}

export function writeSidebarWidth(width: number): void {
	writeStored(
		"local",
		KEY,
		width === DEFAULT_SIDEBAR_WIDTH ? undefined : String(width),
	);
}

// The width shown in a window `windowWidth` wide, at most half of it.
export function shownSidebarWidth(width: number, windowWidth: number): number {
	return Math.max(
		MIN_SIDEBAR_WIDTH,
		Math.min(width, MAX_SIDEBAR_WIDTH, windowWidth / 2),
	);
}

// The width to keep once the edge has been dragged by `distance`. It stays
// `width` when that changes nothing on the screen, even if less is shown.
export function draggedSidebarWidth(
	width: number,
	distance: number,
	windowWidth: number,
): number {
	const shown = shownSidebarWidth(width, windowWidth);
	const dragged = shownSidebarWidth(Math.round(shown + distance), windowWidth);
	return dragged === shown ? width : dragged;
}
