import { type ReactNode, useRef, useState } from "react";
import { useModalShown } from "../../../components/ui/modal-content.tsx";
import {
	Sheet,
	SheetContent,
	SheetTitle,
} from "../../../components/ui/sheet.tsx";

// Whether the pane is in the sheet. It does not move into it while a dialog is
// shown: the sheet would open over the dialog and take the focus from it.
function useInSheet(wide: boolean): boolean {
	const modalShown = useModalShown();
	const [inSheet, setInSheet] = useState(!wide && !modalShown);
	const next = !wide && (inSheet || !modalShown);
	if (next !== inSheet) setInSheet(next);
	return next;
}

// The frame of the aside pane: side by side with the main thread on wide
// screens, over it otherwise. The children are made anew when it changes
// between the two: keep their input and dialogs out of it, in
// `AsideInputProvider` and `ThreadInputs`.
export function AsideFrame({
	wide,
	onClose,
	children,
}: {
	wide: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	const inSheet = useInSheet(wide);
	if (!inSheet) {
		return (
			<aside
				aria-label="Aside"
				className="min-w-0 flex-1 overflow-y-auto contain-scrolling border-l"
			>
				{children}
			</aside>
		);
	}
	return <AsideSheet onClose={onClose}>{children}</AsideSheet>;
}

// Whether a menu, a popover or a dialog is open besides `sheet`. Tooltips,
// which have other states, do not count.
function isLayerOpen(sheet: HTMLElement | null): boolean {
	const layers = document.querySelectorAll(
		":is([role=dialog], [role=menu], [role=listbox])[data-state=open]",
	);
	return Array.from(layers).some((layer) => layer !== sheet);
}

function AsideSheet({
	onClose,
	children,
}: {
	onClose: () => void;
	children: ReactNode;
}) {
	const contentRef = useRef<HTMLDivElement>(null);
	// Whether the last press on the backdrop was for the sheet and not to
	// dismiss what was open over it, which is gone by the click.
	const pressedRef = useRef(false);
	return (
		<Sheet open>
			{/* Escape is for the composer and editors in the sheet. Clicks on the
			    backdrop are handled here rather than by Radix, which would also
			    close the sheet for a press on the Ask button or one that dismisses
			    a popover. */}
			<SheetContent
				ref={contentRef}
				showCloseButton={false}
				aria-describedby={undefined}
				onEscapeKeyDown={(event) => event.preventDefault()}
				onInteractOutside={(event) => event.preventDefault()}
				onOpenAutoFocus={(event) => event.preventDefault()}
				onCloseAutoFocus={(event) => event.preventDefault()}
				overlayProps={{
					onPointerDown: () => {
						pressedRef.current = !isLayerOpen(contentRef.current);
					},
					onClick: (event) => {
						// Not where the sheet is still sliding to.
						const left = contentRef.current?.offsetLeft ?? 0;
						if (pressedRef.current && event.clientX < left) onClose();
					},
				}}
				// The header, the composer and the replies' last rows paint the
				// page's background over the text scrolling under them.
				className="w-full gap-0 overflow-y-auto contain-scrolling bg-background p-0 text-foreground sm:max-w-xl"
			>
				<SheetTitle className="sr-only">Aside</SheetTitle>
				{children}
			</SheetContent>
		</Sheet>
	);
}
