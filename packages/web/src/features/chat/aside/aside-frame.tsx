import { type ReactNode, useState } from "react";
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
				className="min-w-0 flex-1 overflow-y-auto border-l"
			>
				{children}
			</aside>
		);
	}
	return (
		<Sheet
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			{/* Closed with its close button only: Escape is for the composer and
			    editors in it, and a stray click would lose a draft. */}
			<SheetContent
				showCloseButton={false}
				aria-describedby={undefined}
				onEscapeKeyDown={(event) => event.preventDefault()}
				onInteractOutside={(event) => event.preventDefault()}
				onOpenAutoFocus={(event) => event.preventDefault()}
				onCloseAutoFocus={(event) => event.preventDefault()}
				// The header, the composer and the replies' last rows paint the
				// page's background over the text scrolling under them.
				className="w-full gap-0 overflow-y-auto bg-background p-0 text-foreground sm:max-w-xl"
			>
				<SheetTitle className="sr-only">Aside</SheetTitle>
				{children}
			</SheetContent>
		</Sheet>
	);
}
