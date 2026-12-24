import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";

// `‹ 2/3 ›` for a message with siblings; `index` is zero-based.
export function SiblingSwitcher({
	index,
	count,
	onSelect,
}: {
	index: number;
	count: number;
	onSelect: (index: number) => void;
}) {
	if (count < 2) return null;
	return (
		<div className="flex items-center text-xs text-muted-foreground">
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label="Previous version"
				disabled={index <= 0}
				onClick={() => onSelect(index - 1)}
			>
				<ChevronLeft />
			</Button>
			<span className="tabular-nums">
				{index + 1}/{count}
			</span>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label="Next version"
				disabled={index >= count - 1}
				onClick={() => onSelect(index + 1)}
			>
				<ChevronRight />
			</Button>
		</div>
	);
}
