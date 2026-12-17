import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { UNTITLED } from "../../components/conversations/conversation-list.tsx";
import { Page, Placeholder } from "../../components/layout/page.tsx";
import { ConfirmDialog } from "../../components/settings/confirm-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { apiCall, client } from "../../lib/api.ts";
import type { ConversationSummary, Project } from "../../lib/api-types.ts";
import { countLabel } from "../../lib/message-text.ts";
import { projectTrashQuery, queryKeys, trashQuery } from "../../lib/queries.ts";
import { useLoadMore } from "../../lib/use-load-more.ts";

function formatDeletedAt(deletedAt: number): string {
	return new Date(deletedAt).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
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
						Deleted {formatDeletedAt(conversation.deletedAt)}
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
						`Deleted ${formatDeletedAt(project.deletedAt)} · `}
					{countLabel(project.conversationCount, "conversation")} ·{" "}
					{countLabel(project.documentCount, "document")}
				</span>
			</div>
			<ItemActions busy={busy} onRestore={onRestore} onPurge={onPurge} />
		</li>
	);
}

// The projects in the trash, shown only when there are some.
function TrashedProjects() {
	const queryClient = useQueryClient();
	const projects = useQuery(projectTrashQuery);
	const restore = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.projects[":id"].restore.$post({ param: { id } })),
		onSuccess: (project) => {
			queryClient.setQueryData(queryKeys.project(project.id), project);
			toast(`Project "${project.name}" restored`, {
				action: (
					<Link
						to="/p/$projectId"
						params={{ projectId: project.id }}
						className="text-xs font-medium text-primary underline-offset-4 hover:underline"
					>
						Open
					</Link>
				),
			});
		},
		// Its conversations come back with it.
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversations,
			});
		},
	});
	const [purgeTarget, setPurgeTarget] = useState<Project | null>(null);
	const [purging, setPurging] = useState<ReadonlySet<string>>(new Set());
	const purge = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.projects[":id"].purge.$post({ param: { id } })),
		onMutate: (id) => {
			setPurging((ids) => new Set(ids).add(id));
		},
		onSuccess: (_data, id) => {
			queryClient.removeQueries({ queryKey: queryKeys.project(id) });
			toast("Project deleted permanently");
		},
		onSettled: async (_data, _error, id) => {
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: queryKeys.projects }),
				queryClient.invalidateQueries({ queryKey: queryKeys.conversations }),
			]);
			setPurging((ids) => {
				const rest = new Set(ids);
				rest.delete(id);
				return rest;
			});
		},
	});

	if (projects.isError) {
		return (
			<p className="text-sm text-destructive">
				Could not load the deleted projects: {projects.error.message}
			</p>
		);
	}
	if (projects.data === undefined || projects.data.length === 0) return null;
	return (
		<div className="flex flex-col gap-2">
			<h2 className="text-sm font-semibold">Projects</h2>
			<ul aria-label="Deleted projects" className="flex flex-col gap-2">
				{projects.data.map((project) => (
					<TrashedProjectItem
						key={project.id}
						project={project}
						busy={
							(restore.isPending && restore.variables === project.id) ||
							purging.has(project.id)
						}
						onRestore={() => restore.mutate(project.id)}
						onPurge={() => setPurgeTarget(project)}
					/>
				))}
			</ul>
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
					onConfirm={async () => purge.mutate(purgeTarget.id)}
					onOpenChange={(open) => {
						if (!open) setPurgeTarget(null);
					}}
				/>
			)}
		</div>
	);
}

export function TrashPage() {
	const queryClient = useQueryClient();
	const trash = useInfiniteQuery(trashQuery);
	const more = useLoadMore(queryKeys.trash, trash);
	const restore = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.conversations[":id"].restore.$post({ param: { id } })),
		onSuccess: (conversation) => {
			toast("Conversation restored", {
				action: (
					<Link
						to="/c/$conversationId"
						params={{ conversationId: conversation.id }}
						className="text-xs font-medium text-primary underline-offset-4 hover:underline"
					>
						Open
					</Link>
				),
			});
		},
		// Refreshes both the trash and the sidebar list.
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: queryKeys.conversations }),
	});
	const [purgeTarget, setPurgeTarget] = useState<ConversationSummary | null>(
		null,
	);
	const [purging, setPurging] = useState<ReadonlySet<string>>(new Set());
	const purge = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.conversations[":id"].purge.$post({ param: { id } })),
		onMutate: (id) => {
			setPurging((ids) => new Set(ids).add(id));
		},
		onSuccess: (_data, id) => {
			queryClient.removeQueries({ queryKey: queryKeys.conversation(id) });
			toast("Conversation deleted permanently");
		},
		onSettled: async (_data, _error, id) => {
			await queryClient.invalidateQueries({
				queryKey: queryKeys.conversations,
			});
			setPurging((ids) => {
				const rest = new Set(ids);
				rest.delete(id);
				return rest;
			});
		},
	});
	const deleted = trash.data?.pages.flatMap((page) => page.items) ?? [];
	const projects = useQuery(projectTrashQuery);
	const hasProjects = (projects.data?.length ?? 0) > 0;

	let body: ReactNode;
	if (trash.isPending || projects.isPending) {
		body = <Placeholder>Loading...</Placeholder>;
	} else if (trash.isError) {
		body = (
			<p className="text-sm text-destructive">
				Could not load the trash: {trash.error.message}
			</p>
		);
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
							(restore.isPending && restore.variables === conversation.id) ||
							purging.has(conversation.id)
						}
						onRestore={() => restore.mutate(conversation.id)}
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
			{trash.hasNextPage && (
				<Button
					type="button"
					variant="outline"
					className="self-center"
					disabled={more.loading}
					onClick={() => void more.loadMore()}
				>
					{more.loading ? "Loading..." : "Load more"}
				</Button>
			)}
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
					onConfirm={async () => purge.mutate(purgeTarget.id)}
					onOpenChange={(open) => {
						if (!open) setPurgeTarget(null);
					}}
				/>
			)}
		</Page>
	);
}
