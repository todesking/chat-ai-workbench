import {
	type MutationKey,
	useMutationState,
	useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import {
	purgeConversation,
	purgeProject,
	restoreConversation,
	restoreProject,
} from "../../api/mutations.ts";
import { projectTrashQuery, trashQuery } from "../../api/queries.ts";
import type { ConversationSummary, Project } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { LoadMoreButton } from "../../components/common/load-more-button.tsx";
import { Page, Placeholder } from "../../components/common/page.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Button } from "../../components/ui/button.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { countLabel, formatDateTime } from "../../lib/format.ts";
import { usePagedQuery } from "../../lib/use-paged-query.ts";

// The ids of what running mutations were given: several can run at once.
function usePendingIds(mutationKey: MutationKey) {
	return useMutationState({
		filters: { mutationKey, status: "pending" },
		select: ({ state: { variables } }) =>
			typeof variables === "object" && variables !== null && "id" in variables
				? variables.id
				: undefined,
	});
}

function ItemActions({
	busy,
	onRestore,
	onPurge,
}: {
	busy: boolean;
	onRestore: () => void;
	onPurge: () => void;
}) {
	return (
		<div className="flex shrink-0 gap-2">
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={busy}
				onClick={onRestore}
			>
				Restore
			</Button>
			<Button
				type="button"
				variant="destructive"
				size="sm"
				disabled={busy}
				onClick={onPurge}
			>
				Delete permanently
			</Button>
		</div>
	);
}

function TrashItem({
	conversation,
	busy,
	onRestore,
	onPurge,
}: {
	conversation: ConversationSummary;
	busy: boolean;
	onRestore: () => void;
	onPurge: () => void;
}) {
	const title = conversation.title ?? UNTITLED;
	return (
		<li
			aria-label={title}
			className="flex items-center justify-between gap-2 rounded-lg border border-border px-4 py-3"
		>
			<div className="flex min-w-0 flex-col">
				<span className="truncate text-sm font-medium">{title}</span>
				{conversation.deletedAt !== null && (
					<span className="text-xs text-muted-foreground">
						Deleted {formatDateTime(conversation.deletedAt)}
					</span>
				)}
			</div>
			<ItemActions busy={busy} onRestore={onRestore} onPurge={onPurge} />
		</li>
	);
}

function TrashedProjectItem({
	project,
	busy,
	onRestore,
	onPurge,
}: {
	project: Project;
	busy: boolean;
	onRestore: () => void;
	onPurge: () => void;
}) {
	return (
		<li
			aria-label={project.name}
			className="flex items-center justify-between gap-2 rounded-lg border border-border px-4 py-3"
		>
			<div className="flex min-w-0 flex-col">
				<span className="truncate text-sm font-medium">{project.name}</span>
				<span className="text-xs text-muted-foreground">
					{project.deletedAt !== null &&
						`Deleted ${formatDateTime(project.deletedAt)} · `}
					{countLabel(project.conversationCount, "conversation")} ·{" "}
					{countLabel(project.documentCount, "document")}
				</span>
			</div>
			<ItemActions busy={busy} onRestore={onRestore} onPurge={onPurge} />
		</li>
	);
}

// The projects in the trash, shown only when there are some. The dialog stays
// whatever the list shows.
function TrashedProjects() {
	const projects = useQuery(projectTrashQuery);
	const restore = useAppMutation({
		...restoreProject,
		failureTitle: ({ name }: Project) =>
			`Could not restore the project "${name}"`,
		onSuccess: (project) => {
			toast(`Project "${project.name}" restored`, {
				action: (
					<TextLink className="text-xs font-medium">
						<Link to="/p/$projectId" params={{ projectId: project.id }}>
							Open
						</Link>
					</TextLink>
				),
			});
		},
	});
	const [purgeTarget, setPurgeTarget] = useState<Project | null>(null);
	const purge = useAppMutation({
		...purgeProject,
		failureTitle: ({ name }: Project) =>
			`Could not permanently delete the project "${name}"`,
		onSuccess: () => {
			toast("Project deleted permanently");
		},
	});
	const restoring = usePendingIds(restoreProject.mutationKey);
	const purging = usePendingIds(purgeProject.mutationKey);

	const loadError = (
		<LoadError
			message="Could not load the deleted projects"
			error={projects.error}
		/>
	);
	return (
		<>
			{projects.data === undefined || projects.data.length === 0 ? (
				loadError
			) : (
				<div className="flex flex-col gap-2">
					<h2 className="text-sm font-semibold">Projects</h2>
					{loadError}
					<ul aria-label="Deleted projects" className="flex flex-col gap-2">
						{projects.data.map((project) => (
							<TrashedProjectItem
								key={project.id}
								project={project}
								busy={
									restoring.includes(project.id) || purging.includes(project.id)
								}
								onRestore={() => restore.mutate(project)}
								onPurge={() => setPurgeTarget(project)}
							/>
						))}
					</ul>
				</div>
			)}
			{purgeTarget !== null && (
				<ConfirmDialog
					title="Delete permanently?"
					description={
						<>
							<span className="font-medium wrap-anywhere text-foreground">
								{purgeTarget.name}
							</span>{" "}
							will be deleted with its{" "}
							{countLabel(purgeTarget.documentCount, "document")} and{" "}
							{countLabel(purgeTarget.conversationCount, "conversation")}. This
							cannot be undone. Backups taken before now still contain the
							project.
						</>
					}
					confirmLabel="Delete permanently"
					// Closes at once; the mutation tells of its failure.
					failureTitle={null}
					onConfirm={async () => purge.mutate(purgeTarget)}
					onOpenChange={(open) => {
						if (!open) setPurgeTarget(null);
					}}
				/>
			)}
		</>
	);
}

export function TrashPage() {
	const trash = usePagedQuery(trashQuery);
	const restore = useAppMutation({
		...restoreConversation,
		failureTitle: ({ title }: ConversationSummary) =>
			`Could not restore the conversation "${title ?? UNTITLED}"`,
		onSuccess: (conversation) => {
			toast("Conversation restored", {
				action: (
					<TextLink className="text-xs font-medium">
						<Link
							to="/c/$conversationId"
							params={{ conversationId: conversation.id }}
						>
							Open
						</Link>
					</TextLink>
				),
			});
		},
	});
	const [purgeTarget, setPurgeTarget] = useState<ConversationSummary | null>(
		null,
	);
	const purge = useAppMutation({
		...purgeConversation,
		failureTitle: ({ title }: ConversationSummary) =>
			`Could not permanently delete the conversation "${title ?? UNTITLED}"`,
		onSuccess: () => {
			toast("Conversation deleted permanently");
		},
	});
	const restoring = usePendingIds(restoreConversation.mutationKey);
	const purging = usePendingIds(purgeConversation.mutationKey);
	const deleted = trash.items ?? [];
	const projects = useQuery(projectTrashQuery);
	const hasProjects = (projects.data?.length ?? 0) > 0;

	let body: ReactNode;
	if (trash.isLoadingError) {
		body = null;
	} else if (trash.isPending || !projects.isFetched) {
		body = <Placeholder>Loading...</Placeholder>;
	} else if (deleted.length === 0 && !trash.hasNextPage) {
		body = (
			<Placeholder>
				{hasProjects ? "No deleted conversations." : "The trash is empty."}
			</Placeholder>
		);
	} else {
		body = (
			<ul aria-label="Deleted conversations" className="flex flex-col gap-2">
				{deleted.map((conversation) => (
					<TrashItem
						key={conversation.id}
						conversation={conversation}
						busy={
							restoring.includes(conversation.id) ||
							purging.includes(conversation.id)
						}
						onRestore={() => restore.mutate(conversation)}
						onPurge={() => setPurgeTarget(conversation)}
					/>
				))}
			</ul>
		);
	}

	return (
		<Page
			title="Trash"
			description="Deleted projects and conversations can be restored or deleted permanently. The conversations of a deleted project stay with it."
		>
			<TrashedProjects />
			{hasProjects && <h2 className="text-sm font-semibold">Conversations</h2>}
			{body}
			<LoadError message="Could not load the trash" error={trash.error} />
			<LoadMoreButton list={trash} className="self-center" />
			{purgeTarget !== null && (
				<ConfirmDialog
					title="Delete permanently?"
					description={
						<>
							<span className="font-medium wrap-anywhere text-foreground">
								{purgeTarget.title ?? UNTITLED}
							</span>{" "}
							will be deleted with its messages and generations. This cannot be
							undone. Backups taken before now still contain the conversation.
						</>
					}
					confirmLabel="Delete permanently"
					// Closes at once; the mutation tells of its failure.
					failureTitle={null}
					onConfirm={async () => purge.mutate(purgeTarget)}
					onOpenChange={(open) => {
						if (!open) setPurgeTarget(null);
					}}
				/>
			)}
		</Page>
	);
}
