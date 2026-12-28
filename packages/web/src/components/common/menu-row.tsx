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

// An item of the sidebar's lists: a link (`children`) and the button of its
// menu, which shows only while it is of use, over the right end of the link's
// text. The row, not the link, has the background for the pointer, which the
// text fades into before the button. Touch screens have no such button.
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
	const shownWithButton = cn(
		"group-hover/row:opacity-100 group-has-aria-expanded/row:opacity-100 no-hover:hidden",
		!focusedByKey && "opacity-0",
	);
	return (
		<li
			className={cn(
				"group/row relative rounded-md hover:bg-sidebar-accent has-aria-expanded:bg-sidebar-accent",
				focusedByKey && "bg-sidebar-accent",
			)}
		>
			{children}
			{/* Opaque under the button, then fading out over the text. */}
			<span
				aria-hidden
				className={cn(
					"pointer-events-none absolute inset-y-0 right-0 w-12 rounded-r-md bg-linear-to-l from-sidebar-accent from-67% to-transparent",
					shownWithButton,
				)}
			/>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost-tint"
						size="icon-xs"
						// The ring is inside, as the lists cut off what is outside. Only
						// colors change slowly, so that the button never shows without
						// what is under it.
						className={cn(
							"absolute top-0 right-0 size-8 transition-colors ring-inset",
							shownWithButton,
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
