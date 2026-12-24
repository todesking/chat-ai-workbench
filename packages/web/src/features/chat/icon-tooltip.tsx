import { type ReactElement, useState } from "react";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

// `needed`, asked when the tooltip would open, tells whether to show it, for a
// button that shows its label itself where there is room.
export function IconTooltip({
	label,
	needed,
	children,
}: {
	label: string;
	needed?: () => boolean;
	children: ReactElement;
}) {
	const [open, setOpen] = useState(false);
	return (
		<TooltipProvider>
			<Tooltip
				open={open}
				onOpenChange={(next) => setOpen(next && (needed?.() ?? true))}
			>
				<TooltipTrigger asChild>{children}</TooltipTrigger>
				<TooltipContent>{label}</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
