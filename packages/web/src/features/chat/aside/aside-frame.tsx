import type { ReactNode } from "react";
import {
	Sheet,
	SheetContent,
	SheetTitle,
} from "../../../components/ui/sheet.tsx";

// The frame of the aside pane: side by side with the main thread on wide
// screens, over it otherwise.
export function AsideFrame({
	wide,
	onClose,
	children,
}: {
	wide: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	if (wide) {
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
