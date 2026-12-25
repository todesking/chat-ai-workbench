import { FoldVertical } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

// Where the provider replaced the history before it with a summary.
export function CompactionDivider() {
	const [open, setOpen] = useState(false);
	return (
		<div className="flex items-center gap-2">
			<span aria-hidden="true" className="h-px flex-1 bg-border" />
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
							<FoldVertical />
							Earlier history compacted
						</Button>
					</TooltipTrigger>
					<TooltipContent>
						From here on, this provider is sent a summary in place of everything
						before this point. The summary is encrypted and cannot be read.
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
			<span aria-hidden="true" className="h-px flex-1 bg-border" />
		</div>
	);
}
