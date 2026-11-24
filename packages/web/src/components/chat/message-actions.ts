import { Copy, Pencil, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { Message } from "../../lib/api-types.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { messageText } from "../../lib/message-text.ts";
import type { MessageAction } from "./message-menu.tsx";
import { displayedContent } from "./message-view.tsx";

async function copyText(text: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast.success("Copied to the clipboard");
	} catch (error) {
		toast.error("Could not copy the message", {
			description: error instanceof Error ? error.message : undefined,
		});
	}
}

export type ActionContext = {
	live: LiveGeneration | undefined;
	parent: Message | undefined;
	// Edit and regenerate wait while a reply is being generated or posted.
	busy: boolean;
	edit: (message: Message) => void;
	regenerate: (message: Message & { parentId: string }) => void;
};

// The items of a message's menu, in display order.
export function messageActions(
	message: Message,
	context: ActionContext,
): MessageAction[] {
	const copy: MessageAction = {
		label: "Copy",
		icon: Copy,
		onSelect: () =>
			void copyText(messageText(displayedContent(message, context.live))),
	};
	if (message.role === "user") {
		return [
			copy,
			{
				label: "Edit",
				icon: Pencil,
				onSelect: () => context.edit(message),
				disabled: context.busy,
			},
		];
	}
	const { parentId } = message;
	return [
		copy,
		{
			label: "Regenerate",
			icon: RefreshCw,
			onSelect: () => {
				if (parentId !== null) context.regenerate({ ...message, parentId });
			},
			// Generations must follow a user message.
			disabled: context.busy || context.parent?.role !== "user",
		},
	];
}
