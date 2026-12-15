import {
	useInfiniteQuery,
	useMutation,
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
import type { ConversationSummary } from "../../lib/api-types.ts";
import { queryKeys, trashQuery } from "../../lib/queries.ts";
import { useLoadMore } from "../../lib/use-load-more.ts";

function formatDeletedAt(deletedAt: number): string {
	return new Date(deletedAt).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});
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
		</li>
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

	let body: ReactNode;
	if (trash.isPending) body = <Placeholder>Loading...</Placeholder>;
	else if (trash.isError) {
		body = (
			<p className="text-sm text-destructive">
				Could not load the trash: {trash.error.message}
			</p>
		);
	} else if (deleted.length === 0 && !trash.hasNextPage) {
		body = <Placeholder>The trash is empty.</Placeholder>;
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
			description="Deleted conversations can be restored or deleted permanently."
		>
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
