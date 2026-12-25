import type { LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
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
	return (
		<TooltipProvider>
			<Tooltip open={open} onOpenChange={setOpen}>
				<TooltipTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="font-normal text-muted-foreground"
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
				<TooltipContent>{children}</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
