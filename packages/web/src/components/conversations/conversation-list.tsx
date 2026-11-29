import {
	useInfiniteQuery,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { apiCall, client } from "../../lib/api.ts";
import type { ConversationSummary } from "../../lib/api-types.ts";
import { formatUpdatedAt, groupByDate } from "../../lib/date-groups.ts";
import { conversationListQuery, queryKeys } from "../../lib/queries.ts";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";
import { useTitleRegeneration } from "./use-title-regeneration.ts";

export const UNTITLED = "New conversation";

function useDeleteConversation() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	const invalidate = () =>
		queryClient.invalidateQueries({ queryKey: queryKeys.conversations });

	const restore = useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.conversations[":id"].restore.$post({ param: { id } })),
		onSettled: invalidate,
	});

	return useMutation({
		mutationFn: (id: string) =>
			apiCall(client.api.conversations[":id"].$delete({ param: { id } })),
		onSuccess: (conversation) => {
			void invalidate();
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
					onClick: () => restore.mutate(conversation.id),
				},
			});
		},
	});
}

function ConversationItem({
	conversation,
	now,
	regeneratingTitle,
	onRegenerateTitle,
	onDelete,
}: {
	conversation: ConversationSummary;
	now: Date;
	regeneratingTitle: boolean;
	onRegenerateTitle: (id: string) => void;
	onDelete: (id: string) => void;
}) {
	const title = conversation.title ?? UNTITLED;
	return (
		<li className="relative">
			<Link
				to="/c/$conversationId"
				params={{ conversationId: conversation.id }}
				activeOptions={{ includeSearch: false }}
				className="flex flex-col rounded-md py-1.5 pr-8 pl-2 text-sm hover:bg-sidebar-accent"
				activeProps={{ className: "bg-sidebar-accent font-medium" }}
			>
				<span className="truncate">{title}</span>
				<span className="text-xs text-muted-foreground">
					{formatUpdatedAt(conversation.updatedAt, now)}
				</span>
			</Link>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon-xs"
						className="absolute top-1.5 right-1"
						aria-label={`Actions for ${title}`}
					>
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem
						disabled={regeneratingTitle}
						onSelect={() => onRegenerateTitle(conversation.id)}
					>
						Regenerate title
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onDelete(conversation.id)}>
						Delete
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</li>
	);
}

export function ConversationList() {
	const list = useInfiniteQuery(conversationListQuery);
	const remove = useDeleteConversation();
	const titles = useTitleRegeneration();
	const sentinel = useRef<HTMLDivElement>(null);
	const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;

	useEffect(() => {
		const element = sentinel.current;
		if (element === null || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver((entries) => {
			if (
				entries.some((entry) => entry.isIntersecting) &&
				hasNextPage &&
				!isFetchingNextPage
			) {
				void fetchNextPage();
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [hasNextPage, isFetchingNextPage, fetchNextPage]);

	if (list.isPending) {
		return <p className="px-2 text-xs text-muted-foreground">Loading...</p>;
	}
	if (list.isError) {
		return (
			<p className="px-2 text-xs text-destructive">
				Failed to load conversations: {list.error.message}
			</p>
		);
	}

	const items = list.data.pages.flatMap((page) => page.items);
	if (items.length === 0) {
		return (
			<p className="px-2 text-xs text-muted-foreground">No conversations yet</p>
		);
	}

	const now = new Date();
	return (
		<div className="flex flex-col gap-3">
			{groupByDate(items, now).map((group) => (
				<section key={group.label} aria-label={group.label}>
					<h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
						{group.label}
					</h2>
					<ul className="flex flex-col gap-0.5">
						{group.items.map((conversation) => (
							<ConversationItem
								key={conversation.id}
								conversation={conversation}
								now={now}
								regeneratingTitle={titles.running.has(conversation.id)}
								onRegenerateTitle={titles.start}
								onDelete={(id) => remove.mutate(id)}
							/>
						))}
					</ul>
				</section>
			))}
			<div ref={sentinel} />
			{hasNextPage && (
				<Button
					variant="ghost"
					size="sm"
					disabled={isFetchingNextPage}
					onClick={() => void fetchNextPage()}
				>
					{isFetchingNextPage ? "Loading..." : "Load more"}
				</Button>
			)}
		</div>
	);
}
