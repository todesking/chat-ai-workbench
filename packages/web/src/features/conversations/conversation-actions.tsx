import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import {
	deleteConversation,
	moveConversation,
	renameConversation,
	restoreConversation,
} from "../../api/mutations.ts";
import type { ConversationSummary } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { RenameDialog } from "../../components/common/rename-dialog.tsx";
import { DropdownMenuItem } from "../../components/ui/dropdown-menu.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { MoveToProjectDialog } from "../projects/move-to-project-dialog.tsx";
import { useTitleRegeneration } from "./title-regeneration-provider.tsx";

function useDeleteConversation() {
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	const restore = useAppMutation({
		...restoreConversation,
		failureTitle: ({ title }: ConversationSummary) =>
			`Could not restore the conversation "${title ?? UNTITLED}"`,
	});

	return useAppMutation({
		...deleteConversation,
		failureTitle: ({ title }: ConversationSummary) =>
			`Could not delete the conversation "${title ?? UNTITLED}"`,
		onSuccess: (_deleted, conversation) => {
			if (
				matchRoute({
					to: "/c/$conversationId",
					params: { conversationId: conversation.id },
				})
			) {
				void navigate({ to: "/" });
			}
			toast("Conversation deleted", {
				action: {
					label: "Undo",
					onClick: () => restore.mutate(conversation),
				},
			});
		},
	});
}

type ConversationAction = (conversation: ConversationSummary) => void;

export type ConversationActions = {
	rename: ConversationAction;
	regenerateTitle: ConversationAction;
	regeneratingTitle: (id: string) => boolean;
	move: ConversationAction;
	removeFromProject: ConversationAction;
	remove: ConversationAction;
};

// What the menus of conversations do. The `dialogs` they open must be rendered
// where they stay when a conversation goes away with its menu.
export function useConversationActions(): {
	actions: ConversationActions;
	dialogs: ReactNode;
} {
	// The dialogs tell of errors.
	const rename = useAppMutation({ ...renameConversation, failureTitle: null });
	const move = useAppMutation({ ...moveConversation, failureTitle: null });
	const removeFromProject = useAppMutation({
		...moveConversation,
		failureTitle: ({
			title,
		}: {
			id: string;
			title: string | null;
			projectId: null;
		}) =>
			`Could not remove the conversation "${title ?? UNTITLED}" from its project`,
	});
	const remove = useDeleteConversation();
	const titles = useTitleRegeneration();
	const [renaming, setRenaming] = useState<ConversationSummary | null>(null);
	const [moving, setMoving] = useState<ConversationSummary | null>(null);

	return {
		actions: {
			rename: setRenaming,
			regenerateTitle: titles.start,
			regeneratingTitle: (id) => titles.running.has(id),
			move: setMoving,
			removeFromProject: ({ id, title }) =>
				removeFromProject.mutate({ id, title, projectId: null }),
			remove: (conversation) => remove.mutate(conversation),
		},
		dialogs: (
			<>
				{renaming !== null && (
					<RenameDialog
						title="Rename conversation"
						description="Set the title of this conversation."
						label="Title"
						target="the conversation title"
						currentName={renaming.title ?? ""}
						failureTitle={`Could not rename the conversation "${renaming.title ?? UNTITLED}"`}
						onSave={(title) => rename.mutateAsync({ id: renaming.id, title })}
						onOpenChange={(open) => {
							if (!open) setRenaming(null);
						}}
					/>
				)}
				{moving !== null && (
					<MoveToProjectDialog
						title={moving.title ?? UNTITLED}
						currentProjectId={moving.projectId}
						onMove={(projectId) =>
							move.mutateAsync({ id: moving.id, projectId })
						}
						onOpenChange={(open) => {
							if (!open) setMoving(null);
						}}
					/>
				)}
			</>
		),
	};
}

export function ConversationMenuItems({
	conversation,
	actions,
}: {
	conversation: ConversationSummary;
	actions: ConversationActions;
}) {
	return (
		<>
			<DropdownMenuItem onSelect={() => actions.rename(conversation)}>
				Rename…
			</DropdownMenuItem>
			<DropdownMenuItem
				disabled={actions.regeneratingTitle(conversation.id)}
				onSelect={() => actions.regenerateTitle(conversation)}
			>
				Regenerate title
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => actions.move(conversation)}>
				Move to project…
			</DropdownMenuItem>
			{conversation.projectId !== null && (
				<DropdownMenuItem
					onSelect={() => actions.removeFromProject(conversation)}
				>
					Remove from project
				</DropdownMenuItem>
			)}
			<DropdownMenuItem
				variant="destructive"
				onSelect={() => actions.remove(conversation)}
			>
				Delete
			</DropdownMenuItem>
		</>
	);
}
