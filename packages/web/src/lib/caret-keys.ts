// Releases the panes with `contain-scrolling` while Home or End takes effect:
// in a text field in a contained pane, Chromium on macOS ignores these keys
// instead of moving the caret.
export function releaseScrollingForCaretKeys(): void {
	const root = document.documentElement;
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.key !== "Home" && event.key !== "End") return;
			root.dataset.caretKey = "";
			// The key takes effect right after the event's listeners.
			setTimeout(() => {
				delete root.dataset.caretKey;
			});
		},
		{ capture: true },
	);
}
