import { ChevronDown, type LucideIcon } from "lucide-react";
import { IconTooltip } from "../../components/common/icon-tooltip.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";

export type MessageCommand = {
	label: string;
	icon: LucideIcon;
	onSelect: () => void;
	disabled?: boolean;
};

// An icon opening a menu of commands, with a chevron to show that it opens a
// menu; disabled when all of them are.
export type MessageSubmenu = {
	label: string;
	icon: LucideIcon;
	items: readonly MessageCommand[];
};

export type MessageAction = MessageCommand | MessageSubmenu;

function CommandButton({
	label,
	icon: Icon,
	onSelect,
	disabled,
}: MessageCommand) {
	return (
		<IconTooltip label={label}>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label={label}
				onClick={onSelect}
				disabled={disabled}
			>
				<Icon />
			</Button>
		</IconTooltip>
	);
}

function SubmenuButton({ label, icon: Icon, items }: MessageSubmenu) {
	return (
		<DropdownMenu>
			<IconTooltip label={label}>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="xs"
						className="gap-0.5 px-1.5"
						aria-label={label}
						disabled={items.every((item) => item.disabled === true)}
					>
						<Icon />
						<ChevronDown />
					</Button>
				</DropdownMenuTrigger>
			</IconTooltip>
			<DropdownMenuContent align="end">
				{items.map(({ label, icon: ItemIcon, onSelect, disabled }) => (
					<DropdownMenuItem key={label} onSelect={onSelect} disabled={disabled}>
						<ItemIcon />
						{label}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function MessageActionBar({
	actions,
}: {
	actions: readonly MessageAction[];
}) {
	return actions.map((action) =>
		"items" in action ? (
			<SubmenuButton key={action.label} {...action} />
		) : (
			<CommandButton key={action.label} {...action} />
		),
	);
}
