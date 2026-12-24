import type { MouseEvent } from "react";

// The `onClick` of a table row that opens something. Clicks on the row's own
// links and buttons, and on menus portalled out of the row, do not open it,
// nor does selecting text.
export function rowClick(onOpen: () => void) {
	return (event: MouseEvent<HTMLElement>) => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		if (!event.currentTarget.contains(target)) return;
		if (target.closest("a, button") !== null) return;
		if (window.getSelection()?.type === "Range") return;
		onOpen();
	};
}
