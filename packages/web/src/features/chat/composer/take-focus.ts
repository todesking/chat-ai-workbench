// Focuses a text box when it is shown, unless a dialog has the focus: a text box
// made anew behind one would take it for a moment, and the dialog's field gets
// it back with all of its text selected, for the next key to overwrite.
export function takeFocus(element: HTMLElement): boolean {
	const { activeElement } = document;
	if (activeElement?.closest("[data-slot=dialog-content]")) return false;
	element.focus();
	return true;
}
