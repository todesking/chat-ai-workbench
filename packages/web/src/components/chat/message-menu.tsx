import { Ellipsis, type LucideIcon } from "lucide-react";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";

export type MessageAction = {
	label: string;
	icon: LucideIcon;
	onSelect: () => void;
	disabled?: boolean;
};

export function MessageMenu({
	actions,
}: {
	actions: readonly MessageAction[];
}) {
	if (actions.length === 0) return null;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon-xs" aria-label="Message actions">
					<Ellipsis />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto">
				{actions.map(({ label, icon: Icon, onSelect, disabled }) => (
					<DropdownMenuItem key={label} onSelect={onSelect} disabled={disabled}>
						<Icon />
						{label}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
