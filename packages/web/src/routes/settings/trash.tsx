import {
	useInfiniteQuery,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { UNTITLED } from "../../components/conversations/conversation-list.tsx";
import { Page, Placeholder } from "../../components/layout/page.tsx";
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
	restoring,
	onRestore,
}: {
	conversation: ConversationSummary;
	restoring: boolean;
	onRestore: () => void;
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
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={restoring}
				onClick={onRestore}
			>
				Restore
			</Button>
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
						restoring={
							restore.isPending && restore.variables === conversation.id
						}
						onRestore={() => restore.mutate(conversation.id)}
					/>
				))}
			</ul>
		);
	}

	return (
		<Page title="Trash" description="Deleted conversations can be restored.">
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
		</Page>
	);
}
