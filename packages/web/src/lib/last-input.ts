let wasPress = false;
window.addEventListener(
	"pointerdown",
	() => {
		wasPress = true;
	},
	{ capture: true },
);
window.addEventListener(
	"keydown",
	() => {
		wasPress = false;
	},
	{ capture: true },
);

// Whether the last input was a press rather than a key. `:focus-visible` does
// not tell: it matches a button that a menu closed by a press gives the focus.
export function lastInputWasPress(): boolean {
	return wasPress;
}
