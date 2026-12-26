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
			<Tooltip open={open} onOpenChange={setOpen}>
				<TooltipTrigger asChild>{children}</TooltipTrigger>
				<TooltipContent>{label}</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
