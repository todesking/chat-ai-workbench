import { Dialog as DialogPrimitive } from "radix-ui";
import { type ComponentProps, useState } from "react";

const TOASTER = "[data-sonner-toaster]";

// The focused element or, inside a menu, the button of the menu, as the menu
// closes when one of its items opens a dialog.
function focusedOpener(): HTMLElement | null {
	let element = document.activeElement;
	let menu = element?.closest("[role=menu]");
	while (menu) {
		element = document.getElementById(
			menu.getAttribute("aria-labelledby") ?? "",
		);
		menu = element?.closest("[role=menu]");
	}
	return element instanceof HTMLElement && element !== document.body
		? element
		: null;
}

// The content of a modal dialog, which gives the focus back to what had it
// before the dialog opened: Radix does so only for its own trigger. The focus
// is left alone when it has moved elsewhere meanwhile, and when
// `onCloseAutoFocus` prevents the default. A press on a toast, which is over the
// dialog, does not close it. Must be mounted only while the dialog is shown, as
// a child of Radix's portal is.
export function ModalContent({
	onCloseAutoFocus,
	onInteractOutside,
	...props
}: ComponentProps<typeof DialogPrimitive.Content>) {
	// Taken while rendering, before a field with `autoFocus` gets the focus.
	const [opener] = useState(focusedOpener);
	return (
		<DialogPrimitive.Content
			{...props}
			onInteractOutside={(event) => {
				onInteractOutside?.(event);
				const { target } = event.detail.originalEvent;
				if (target instanceof Element && target.closest(TOASTER)) {
					event.preventDefault();
				}
			}}
			onCloseAutoFocus={(event) => {
				onCloseAutoFocus?.(event);
				if (event.defaultPrevented) return;
				if (document.activeElement !== document.body) return;
				opener?.focus({ preventScroll: true });
			}}
		/>
	);
}
