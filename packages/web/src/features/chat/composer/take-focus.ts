import { inChosenField } from "../../../lib/chosen-field.ts";
import { NO_HOVER_QUERY } from "../../../lib/use-media-query.ts";

// Focuses a text box when it is shown, unless a dialog has the focus: a text box
// made anew behind one would take it for a moment, and the dialog's field gets
// it back with all of its text selected, for the next key to overwrite.
export function takeFocus(element: HTMLElement): boolean {
	const { activeElement } = document;
	if (activeElement?.closest("[data-slot=dialog-content]")) return false;
	element.focus();
	return true;
}

// The same, but not on touch screens, where it would open the soft keyboard.
export function takeFocusWithoutKeyboard(element: HTMLElement): boolean {
	return !window.matchMedia(NO_HOVER_QUERY).matches && takeFocus(element);
}

// The same for a page's composer as the page opens. Not when the user has gone
// to another field while the page was loading.
export function takeFocusOnOpening(element: HTMLElement): boolean {
	return !inChosenField() && takeFocusWithoutKeyboard(element);
}
