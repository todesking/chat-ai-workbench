import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
	createContext,
	type ReactNode,
	useContext,
	useMemo,
	useState,
} from "react";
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
import { useTitleRegeneration } from "./use-title-regeneration.ts";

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
				// Unsaved edits go with the conversation, so do not ask about them.
				void navigate({ to: "/", ignoreBlocker: true });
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

type ConversationActions = {
	rename: ConversationAction;
	regenerateTitle: ConversationAction;
	regeneratingTitle: (id: string) => boolean;
	move: ConversationAction;
	removeFromProject: ConversationAction;
	remove: ConversationAction;
};

const ConversationActionsContext = createContext<ConversationActions | null>(
	null,
);

function useConversationActions(): ConversationActions {
	const actions = useContext(ConversationActionsContext);
	if (actions === null) throw new Error("No ConversationActionsProvider");
	return actions;
}

// What the menus of conversations do, with the dialogs they open. In the
// layout, so that all menus share it, and a dialog and a regeneration stay when
// the conversation, its menu or the sidebar around it goes away.
export function ConversationActionsProvider({
	children,
}: {
	children: ReactNode;
}) {
	// The dialogs tell of errors.
	const rename = useAppMutation({ ...renameConversation, failureTitle: null });
	const move = useAppMutation({ ...moveConversation, failureTitle: null });
	const { mutate: removeFromProject } = useAppMutation({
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
	const { mutate: remove } = useDeleteConversation();
	const { running, start } = useTitleRegeneration();
	const [renaming, setRenaming] = useState<ConversationSummary | null>(null);
	const [moving, setMoving] = useState<ConversationSummary | null>(null);
	const actions = useMemo(
		(): ConversationActions => ({
			rename: setRenaming,
			regenerateTitle: start,
			regeneratingTitle: (id) => running.has(id),
			move: setMoving,
			removeFromProject: ({ id, title }) =>
				removeFromProject({ id, title, projectId: null }),
			remove: (conversation) => remove(conversation),
		}),
		[start, running, removeFromProject, remove],
	);

	return (
		<ConversationActionsContext value={actions}>
			{children}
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
					onMove={(projectId) => move.mutateAsync({ id: moving.id, projectId })}
					onOpenChange={(open) => {
						if (!open) setMoving(null);
					}}
				/>
			)}
		</ConversationActionsContext>
	);
}

export function ConversationMenuItems({
	conversation,
}: {
	conversation: ConversationSummary;
}) {
	const actions = useConversationActions();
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
