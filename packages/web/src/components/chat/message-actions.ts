import { Copy, Info, Pencil, RefreshCw, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import type { Message } from "../../lib/api-types.ts";
import type { RegenerateTarget } from "../../lib/chat-api.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { messageCopyText } from "../../lib/message-text.ts";
import type { MessageAction, MessageCommand } from "./message-action-bar.tsx";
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
	regenerate: (target: RegenerateTarget) => void;
	regenerateWithChanges: (target: {
		parentId: string;
		generationId: string;
	}) => void;
	showDetails: (generationId: string) => void;
};

// The actions shown under a message, in display order.
export function messageActions(
	message: Message,
	context: ActionContext,
): MessageAction[] {
	const copy: MessageCommand = {
		label: "Copy",
		icon: Copy,
		onSelect: () =>
			void copyText(messageCopyText(displayedContent(message, context.live))),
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
	const generationId = message.generation?.id ?? null;
	// Generations must follow a user message.
	const cannotRegenerate = context.busy || context.parent?.role !== "user";
	return [
		copy,
		{
			label: "Regenerate",
			icon: RefreshCw,
			items: [
				{
					label: "Regenerate",
					icon: RefreshCw,
					onSelect: () => {
						if (parentId !== null) {
							context.regenerate({ parentId, generationId });
						}
					},
					disabled: cannotRegenerate,
				},
				{
					label: "Regenerate with changes",
					icon: SlidersHorizontal,
					onSelect: () => {
						if (parentId !== null && generationId !== null) {
							context.regenerateWithChanges({ parentId, generationId });
						}
					},
					// The editor starts from the reply's generation settings.
					disabled: cannotRegenerate || generationId === null,
				},
			],
		},
		{
			label: "Generation details",
			icon: Info,
			onSelect: () => {
				if (generationId !== null) context.showDetails(generationId);
			},
			disabled: generationId === null,
		},
	];
}
