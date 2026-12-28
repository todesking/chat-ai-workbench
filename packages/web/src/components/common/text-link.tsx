import { cn } from "cn";
import { Slot } from "radix-ui";
import type { ReactElement } from "react";

// Gives the `<Link>` or `<a>` in it the look of a link.
export function TextLink({
	className,
	children,
}: {
	className?: string;
	children: ReactElement;
}) {
	return (
		<Slot.Root
			className={cn(
				"text-primary underline-offset-4 hover:underline",
				className,
			)}
		>
			{children}
		</Slot.Root>
	);
}
