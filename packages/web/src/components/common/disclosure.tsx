import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "../ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible.tsx";

// Content hidden under a button with its label until expanded. `header` lays
// out the button's line to put something beside the button; it must keep the
// button at the same place in its elements, or the button is mounted again and
// loses its focus.
export function Disclosure({
	label,
	header = (trigger) => trigger,
	className,
	contentClassName,
	children,
}: {
	label: string;
	header?: (trigger: ReactNode) => ReactNode;
	className?: string;
	contentClassName?: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<Collapsible open={open} onOpenChange={setOpen} className={className}>
			{header(
				<CollapsibleTrigger asChild>
					<Button type="button" variant="ghost" size="xs">
						<ChevronRight className={open ? "rotate-90" : undefined} />
						{label}
					</Button>
				</CollapsibleTrigger>,
			)}
			<CollapsibleContent className={cn("pt-2", contentClassName)}>
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}
