import { MessagesSquare } from "lucide-react";
import type { AsideGroup } from "../../lib/conversation-tree.ts";
import { countLabel } from "../../lib/format.ts";
import { quotePreview } from "../../lib/message-text.ts";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";

export type AsideList = {
	groups: readonly AsideGroup[];
	// Opens the branch through the given message in the aside pane.
	onOpen: (messageId: string) => void;
};

// "n asides" on a reply: the quotes asked about, each opening its newest
// branch.
export function AsideListMenu({ groups, onOpen }: AsideList) {
	if (groups.length === 0) return null;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="xs" className="text-muted-foreground">
					<MessagesSquare />
					{countLabel(groups.length, "aside")}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto max-w-sm">
				{groups.map((group) => (
					<DropdownMenuItem
						key={group.quote}
						onSelect={() => onOpen(group.latestLeafId)}
						className="flex-col items-start gap-0.5"
					>
						<span className="line-clamp-2 border-l-2 pl-2 wrap-anywhere">
							{quotePreview(group.quote)}
						</span>
						<span className="pl-2 text-xs text-muted-foreground">
							{countLabel(group.count, "question")}
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
