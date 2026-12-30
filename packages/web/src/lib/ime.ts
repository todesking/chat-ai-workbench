// Safari reports the key that ends an IME conversion (Enter, Escape) with
// isComposing = false but keyCode 229.
const IME_KEY_CODE = 229;

// Whether a keydown belongs to an IME conversion rather than to the page.
export function isImeKeyEvent(event: {
	isComposing: boolean;
	keyCode?: number;
}): boolean {
	return event.isComposing || event.keyCode === IME_KEY_CODE;
}

// For a layer's onEscapeKeyDown: keeps it open when Escape cancels a
// conversion.
export function keepOpenWhileComposing(
	onEscapeKeyDown?: (event: KeyboardEvent) => void,
) {
	return (event: KeyboardEvent) => {
		if (isImeKeyEvent(event)) event.preventDefault();
		onEscapeKeyDown?.(event);
	};
}

// Keeps an Escape that cancels a conversion from every other listener, so that
// it closes and stops nothing. Vivaldi also takes the focus out of a text field
// on an Escape that gets through the page, even one with its default prevented.
export function stopComposingEscape(): void {
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Escape" && isImeKeyEvent(event)) {
				event.stopImmediatePropagation();
			}
		},
		{ capture: true },
	);
}
