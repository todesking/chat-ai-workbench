let chosen: EventTarget | null = null;
for (const type of ["focusin", "pointerdown", "input"]) {
	window.addEventListener(
		type,
		({ target }) => {
			if (target instanceof Element && target.matches("input, textarea")) {
				chosen = target;
			}
		},
		{ capture: true },
	);
}

// To call when another page starts to open.
export function forgetChosenField(): void {
	chosen = null;
}

// Whether the focus is in a text field that the user has gone to, or typed in,
// since the page started to open. One that merely kept the focus from the page
// before does not count.
export function inChosenField(): boolean {
	return chosen !== null && document.activeElement === chosen;
}
