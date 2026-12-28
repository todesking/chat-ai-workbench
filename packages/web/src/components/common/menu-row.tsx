import { cn } from "cn";
import { Ellipsis } from "lucide-react";
import { type ReactNode, useState } from "react";
import { lastInputWasPress } from "../../lib/last-input.ts";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";

// An item of the sidebar's lists: a link (`children`) and, over its right end,
// the button of its menu, which shows only while it is of use. Touch screens
// have no such button, so the link leaves room for it with `pr-8 no-hover:pr-2`.
export function MenuRow({
	label,
	menu,
	children,
}: {
	label: string;
	menu: ReactNode;
	children: ReactNode;
}) {
	const [focusedByKey, setFocusedByKey] = useState(false);
	return (
		<li className="group/row relative">
			{children}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon-xs"
						// The ring is inside, as the lists cut off what is outside.
						className={cn(
							"absolute top-0 right-0 size-8 ring-inset group-hover/row:opacity-100 aria-expanded:opacity-100 no-hover:hidden",
							!focusedByKey && "opacity-0",
						)}
						aria-label={label}
						onFocus={() => setFocusedByKey(!lastInputWasPress())}
						onBlur={() => setFocusedByKey(false)}
					>
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start">{menu}</DropdownMenuContent>
			</DropdownMenu>
		</li>
	);
}
