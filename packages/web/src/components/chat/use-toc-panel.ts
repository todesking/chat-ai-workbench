import { useState } from "react";
import { readTocShown, writeTocShown } from "../../lib/toc-state.ts";

export type TocPanel = {
	// Shown beside the main thread.
	inline: boolean;
	// Whether it belongs in a sheet now, and whether the sheet is open.
	inSheet: boolean;
	sheetOpen: boolean;
	// The look of the button that calls `toggle`.
	pressed: boolean;
	toggle: () => void;
	closeSheet: () => void;
};

// Where the table of contents is: beside the main thread on wide screens
// (kept across pages), in a sheet on narrow ones and while an aside takes the
// column's place.
export function useTocPanel({
	wide,
	asideShown,
}: {
	wide: boolean;
	asideShown: boolean;
}): TocPanel {
	const [shown, setShown] = useState(readTocShown);
	const sheetMode = !wide ? "narrow" : asideShown ? "aside" : null;
	// The mode the sheet was opened in: it closes when the mode changes.
	const [sheetIn, setSheetIn] = useState<typeof sheetMode>(null);
	if (sheetIn !== null && sheetIn !== sheetMode) setSheetIn(null);
	const sheetOpen = sheetIn !== null && sheetIn === sheetMode;

	return {
		inline: sheetMode === null && shown,
		inSheet: sheetMode !== null,
		sheetOpen,
		pressed: sheetMode === null ? shown : sheetOpen,
		toggle: () => {
			if (sheetMode === null) {
				setShown(!shown);
				writeTocShown(!shown);
			} else {
				setSheetIn(sheetOpen ? null : sheetMode);
			}
		},
		closeSheet: () => setSheetIn(null),
	};
}
