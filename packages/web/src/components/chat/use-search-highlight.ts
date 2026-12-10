import { splitSearchQuery } from "@caw/core/shared";
import { useEffect } from "react";
import { highlightRanges } from "../../lib/text-highlight.ts";

// The elements holding a message's text (what the search looks into), as
// opposed to its toolbar, activity, editor and the composers.
const MESSAGE_TEXT_SELECTOR = "[data-message-text]";

// The `::highlight()` name styled in `index.css`.
export const SEARCH_HIGHLIGHT = "search-match";

function highlightSupported(): boolean {
	return (
		typeof CSS !== "undefined" &&
		"highlights" in CSS &&
		typeof Highlight !== "undefined"
	);
}

// Highlights the terms of the search query `q` in the message texts on the
// page (both threads, wherever the aside pane is rendered) with the CSS
// Custom Highlight API, again whenever the page changes. Does nothing where
// the API is missing.
export function useSearchHighlight(q: string | undefined): void {
	useEffect(() => {
		if (q === undefined || !highlightSupported()) return;
		const terms = splitSearchQuery(q);
		if (terms.length === 0) return;
		const highlight = new Highlight();
		CSS.highlights.set(SEARCH_HIGHLIGHT, highlight);
		let frame = 0;
		const update = () => {
			frame = 0;
			highlight.clear();
			for (const root of document.querySelectorAll(MESSAGE_TEXT_SELECTOR)) {
				for (const range of highlightRanges(root, terms)) highlight.add(range);
			}
		};
		update();
		const observer = new MutationObserver(() => {
			if (frame === 0) frame = requestAnimationFrame(update);
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
			if (CSS.highlights.get(SEARCH_HIGHLIGHT) === highlight) {
				CSS.highlights.delete(SEARCH_HIGHLIGHT);
			}
		};
	}, [q]);
}
