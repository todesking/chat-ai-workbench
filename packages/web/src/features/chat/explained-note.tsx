import type { LucideIcon } from "lucide-react";
import { type PointerEvent, type ReactNode, useState } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

// A muted note in a reply that a tooltip explains.
export function ExplainedNote({
	icon: Icon,
	label,
	children,
}: {
	icon: LucideIcon;
	label: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	// Radix waits for the pointer's next move, to let it go from the note to the
	// tooltip, and gets none when the pointer has left the page.
	const closeOnLeavingPage = ({ nativeEvent, pointerType }: PointerEvent) => {
		// React's own `relatedTarget` is the window then.
		if (pointerType !== "touch" && nativeEvent.relatedTarget === null) {
			setOpen(false);
		}
	};
	return (
		<TooltipProvider>
			<Tooltip open={open} onOpenChange={setOpen}>
				<TooltipTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="font-normal text-muted-foreground"
						onPointerLeave={closeOnLeavingPage}
						onClick={(event) => {
							// A press closes a tooltip, but a touch has no other way to
							// open it.
							event.preventDefault();
							setOpen(true);
						}}
					>
						<Icon />
						{label}
					</Button>
				</TooltipTrigger>
				<TooltipContent onPointerLeave={closeOnLeavingPage}>
					{children}
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
