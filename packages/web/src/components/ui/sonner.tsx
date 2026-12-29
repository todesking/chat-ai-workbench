import {
	CircleCheckIcon,
	InfoIcon,
	Loader2Icon,
	OctagonXIcon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import type * as React from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useColorScheme } from "../../lib/use-color-scheme.ts";

const TOKEN_STYLE: React.CSSProperties & Record<`--${string}`, string> = {
	"--normal-bg": "var(--popover)",
	"--normal-text": "var(--popover-foreground)",
	"--normal-border": "var(--border)",
	"--border-radius": "var(--radius-md)",
};

// Important, as sonner's own styles are in no layer and would win.
const TOAST_OPTIONS: ToasterProps["toastOptions"] = {
	closeButtonAriaLabel: "Close",
	classNames: {
		// It stays until closed, so it can be closed over a modal dialog too, which
		// takes the pointer from the page.
		error: "pointer-events-auto",
		// Beside the text instead of over the corner.
		closeButton:
			"static! order-last -mt-0.5 size-6! shrink-0 transform-none! self-start rounded-sm! border-none! bg-transparent! text-muted-foreground! outline-none hover:bg-accent! hover:text-foreground! focus-visible:ring-3! focus-visible:ring-ring/50! [&_svg]:pointer-events-none",
	},
};

const Toaster = ({ ...props }: ToasterProps) => {
	// Sonner's "system" would not follow `data-theme` as the design tokens do.
	const scheme = useColorScheme();
	return (
		<Sonner
			theme={scheme}
			className="toaster group"
			icons={{
				success: <CircleCheckIcon className="size-4" />,
				info: <InfoIcon className="size-4" />,
				warning: <TriangleAlertIcon className="size-4" />,
				error: <OctagonXIcon className="size-4" />,
				loading: <Loader2Icon className="size-4 animate-spin" />,
				close: <XIcon className="size-4" />,
			}}
			toastOptions={TOAST_OPTIONS}
			style={TOKEN_STYLE}
			{...props}
		/>
	);
};

export { Toaster };
