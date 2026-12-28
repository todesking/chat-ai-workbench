import { cn } from "cn";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button.tsx";
import { IconTooltip } from "./icon-tooltip.tsx";

// A filter in effect, with a button that removes it, at most as wide as the
// element around it.
export function FilterChip({
	icon,
	label,
	value,
	valueClassName,
	removeLabel,
	onRemove,
}: {
	icon?: ReactNode;
	label?: string;
	value: string;
	valueClassName?: string;
	removeLabel: string;
	onRemove: () => void;
}) {
	return (
		<div className="flex w-fit max-w-full items-center gap-1 rounded-full border border-border bg-muted py-0.5 pr-0.5 pl-2.5 text-xs">
			{icon}
			{label !== undefined && (
				<span className="text-muted-foreground">{label}:</span>
			)}
			<span
				className={cn("truncate font-medium", valueClassName)}
				title={value}
			>
				{value}
			</span>
			<IconTooltip label={removeLabel}>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="rounded-full"
					aria-label={removeLabel}
					onClick={onRemove}
				>
					<X />
				</Button>
			</IconTooltip>
		</div>
	);
}
