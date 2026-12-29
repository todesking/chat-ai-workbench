import { cn } from "cn";
import type * as React from "react";

// What decides where the letters are.
const TEXTAREA_TEXT = "px-2.5 py-2 text-base md:text-sm";

// `muted` fills the box, to tell a read-only text from an editable one.
function Textarea({
	className,
	muted = false,
	...props
}: React.ComponentProps<"textarea"> & { muted?: boolean }) {
	return (
		<textarea
			data-slot="textarea"
			className={cn(
				"flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-transparent transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
				TEXTAREA_TEXT,
				muted && "bg-muted dark:bg-accent",
				className,
			)}
			{...props}
		/>
	);
}

export { TEXTAREA_TEXT, Textarea };
