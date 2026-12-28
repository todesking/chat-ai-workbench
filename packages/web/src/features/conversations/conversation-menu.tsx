import { Ellipsis } from "lucide-react";
import type { ConversationDetail } from "../../api/types.ts";
import { IconTooltip } from "../../components/common/icon-tooltip.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
	ConversationMenuItems,
	useConversationActions,
} from "./conversation-actions.tsx";

// The menu in the header of a conversation; none in the trash, where a dialog
// opened before stays.
export function ConversationMenu({
	conversation,
}: {
	conversation: ConversationDetail;
}) {
	const { actions, dialogs } = useConversationActions();
	return (
		<>
			{conversation.deletedAt === null && (
				<DropdownMenu>
					<IconTooltip label="Conversation actions">
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Conversation actions"
							>
								<Ellipsis />
							</Button>
						</DropdownMenuTrigger>
					</IconTooltip>
					<DropdownMenuContent align="end">
						<ConversationMenuItems
							conversation={conversation}
							actions={actions}
						/>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{dialogs}
		</>
	);
}
