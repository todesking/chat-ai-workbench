import { type ReactElement, useState } from "react";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

export function IconTooltip({
	label,
	children,
}: {
	label: string;
	children: ReactElement;
}) {
	const [open, setOpen] = useState(false);
	return (
		<TooltipProvider>
			{/* Otherwise it closes only with a further move after the one that leaves
			    the icon, which does not come when the pointer has left the page. */}
			<Tooltip open={open} onOpenChange={setOpen} disableHoverableContent>
				<TooltipTrigger asChild>{children}</TooltipTrigger>
				<TooltipContent>{label}</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
