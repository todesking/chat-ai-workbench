import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { Ellipsis, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { apiCall, client } from "../../lib/api.ts";
import type { ConversationSummary } from "../../lib/api-types.ts";
import {
	type ConversationMark,
	conversationMark,
} from "../../lib/conversation-status.ts";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { groupByDate } from "../../lib/date-groups.ts";
import {
	conversationListQuery,
	projectListQuery,
	queryKeys,
} from "../../lib/queries.ts";
import { useLoadMore } from "../../lib/use-load-more.ts";
import { LoadError } from "../common/load-error.tsx";
import { MoveToProjectDialog } from "../projects/move-to-project-dialog.tsx";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";
import { RenameConversationDialog } from "./rename-conversation-dialog.tsx";
import { useTitleRegeneration } from "./use-title-regeneration.ts";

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

// Moves a conversation into a project, or out of any with null.
function useMoveConversation() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ id, projectId }: { id: string; projectId: string | null }) =>
			apiCall(
				client.api.conversations[":id"].$patch({
					param: { id },
					json: { projectId },
				}),
			),
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
			void queryClient.invalidateQueries({ queryKey: queryKeys.projectList });
		},
	});
}

function useRenameConversation() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ id, title }: { id: string; title: string }) =>
			apiCall(
				client.api.conversations[":id"].$patch({
					param: { id },
					json: { title },
				}),
			),
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
		},
	});
}

const MARK_LABELS: Record<ConversationMark, string> = {
	generating: "Generating",
	complete: "New reply",
	error: "Reply failed",
};

function StatusMark({ mark }: { mark: ConversationMark }) {
	return (
		<span className="flex size-4 shrink-0 items-center justify-center">
			{mark === "generating" ? (
				<LoaderCircle
					aria-hidden
					className="size-3.5 animate-spin text-muted-foreground"
				/>
			) : (
				<span
					aria-hidden
					className={cn(
						"size-2 rounded-full",
						mark === "complete" ? "bg-primary" : "bg-destructive",
					)}
				/>
			)}
			<span className="sr-only">{MARK_LABELS[mark]}</span>
		</span>
	);
}

function ConversationItem({
	conversation,
	projectName,
	open,
	regeneratingTitle,
	onRegenerateTitle,
	onRename,
	onMove,
	onRemoveFromProject,
	onDelete,
}: {
	conversation: ConversationSummary;
	// Undefined outside a project, or while the project is not known.
	projectName: string | undefined;
	open: boolean;
	regeneratingTitle: boolean;
	onRegenerateTitle: (id: string) => void;
	onRename: (conversation: ConversationSummary) => void;
	onMove: (conversation: ConversationSummary) => void;
	onRemoveFromProject: (id: string) => void;
	onDelete: (id: string) => void;
}) {
	const title = conversation.title ?? UNTITLED;
	const mark = conversationMark(conversation, open);
	return (
		<li className="relative">
			<Link
				to="/c/$conversationId"
				params={{ conversationId: conversation.id }}
				activeOptions={{ includeSearch: false }}
				className="flex items-center gap-1 rounded-md py-1.5 pr-8 pl-2 text-sm hover:bg-sidebar-accent"
				activeProps={{ className: "bg-sidebar-accent font-medium" }}
				title={title}
			>
				{mark !== null && (
					<>
						<StatusMark mark={mark} />
						{/* Parts the label from the title in the link's name. */}{" "}
					</>
				)}
				<span className="min-w-0 flex-1 truncate">{title}</span>
				{projectName !== undefined && (
					<>
						{" "}
						<span className="max-w-1/2 shrink-0 truncate rounded-sm bg-muted px-1 text-xs font-normal text-muted-foreground">
							<span className="sr-only">in project</span> {projectName}
						</span>
					</>
				)}
			</Link>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon-xs"
						className="absolute top-1/2 right-1 -translate-y-1/2"
						aria-label={`Actions for ${title}`}
					>
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem onSelect={() => onRename(conversation)}>
						Rename…
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={regeneratingTitle}
						onSelect={() => onRegenerateTitle(conversation.id)}
					>
						Regenerate title
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onMove(conversation)}>
						Move to project…
					</DropdownMenuItem>
					{conversation.projectId !== null && (
						<DropdownMenuItem
							onSelect={() => onRemoveFromProject(conversation.id)}
						>
							Remove from project
						</DropdownMenuItem>
					)}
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
	const projects = useQuery(projectListQuery);
	const projectNames = new Map(projects.data?.map((p) => [p.id, p.name]));
	const move = useMoveConversation();
	const rename = useRenameConversation();
	const [renaming, setRenaming] = useState<ConversationSummary | null>(null);
	const [moving, setMoving] = useState<ConversationSummary | null>(null);
	const matchRoute = useMatchRoute();
	const openMatch = matchRoute({ to: "/c/$conversationId" });
	const openId = openMatch === false ? undefined : openMatch.conversationId;
	const sentinel = useRef<HTMLDivElement>(null);
	const { hasNextPage, isError } = list;
	const { loading: loadingMore, loadMore } = useLoadMore(
		queryKeys.conversationList,
		list,
	);

	useEffect(() => {
		const element = sentinel.current;
		if (element === null || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver((entries) => {
			if (
				entries.some((entry) => entry.isIntersecting) &&
				hasNextPage &&
				!loadingMore &&
				// Else a page that fails would be requested again without end.
				!isError
			) {
				void loadMore();
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [hasNextPage, loadingMore, isError, loadMore]);

	if (list.isPending) {
		return <p className="px-2 text-xs text-muted-foreground">Loading...</p>;
	}
	const loadError = (
		<LoadError
			message="Failed to load conversations"
			error={list.error}
			className="px-2 text-xs"
		/>
	);
	if (list.data === undefined) return loadError;

	const items = list.data.pages.flatMap((page) => page.items);
	if (items.length === 0) {
		return (
			<>
				<p className="px-2 text-xs text-muted-foreground">
					No conversations yet
				</p>
				{loadError}
			</>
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
								projectName={
									conversation.projectId === null
										? undefined
										: projectNames.get(conversation.projectId)
								}
								open={conversation.id === openId}
								regeneratingTitle={titles.running.has(conversation.id)}
								onRegenerateTitle={titles.start}
								onRename={setRenaming}
								onMove={setMoving}
								onRemoveFromProject={(id) =>
									move.mutate({ id, projectId: null })
								}
								onDelete={(id) => remove.mutate(id)}
							/>
						))}
					</ul>
				</section>
			))}
			<div ref={sentinel} />
			{loadError}
			{hasNextPage && (
				<Button
					variant="ghost"
					size="sm"
					disabled={loadingMore}
					onClick={() => void loadMore()}
				>
					{loadingMore ? "Loading..." : "Load more"}
				</Button>
			)}
			{renaming !== null && (
				<RenameConversationDialog
					currentTitle={renaming.title ?? ""}
					saving={rename.isPending}
					onSave={(title) => {
						rename.mutate(
							{ id: renaming.id, title },
							{ onSuccess: () => setRenaming(null) },
						);
					}}
					onOpenChange={(open) => {
						if (!open) setRenaming(null);
					}}
				/>
			)}
			{moving !== null && (
				<MoveToProjectDialog
					title={moving.title ?? UNTITLED}
					currentProjectId={moving.projectId}
					onMove={(projectId) => {
						move.mutate({ id: moving.id, projectId });
						setMoving(null);
					}}
					onOpenChange={(open) => {
						if (!open) setMoving(null);
					}}
				/>
			)}
		</div>
	);
}
