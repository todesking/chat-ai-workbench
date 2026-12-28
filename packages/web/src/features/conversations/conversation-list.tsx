import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { Ellipsis, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
	deleteConversation,
	moveConversation,
	renameConversation,
	restoreConversation,
} from "../../api/mutations.ts";
import { conversationListQuery, projectListQuery } from "../../api/queries.ts";
import type { ConversationSummary } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { LoadError } from "../../components/common/load-error.tsx";
import { LoadMoreButton } from "../../components/common/load-more-button.tsx";
import { RenameDialog } from "../../components/common/rename-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { usePagedQuery } from "../../lib/use-paged-query.ts";
import {
	type ConversationMark,
	conversationMark,
} from "../chat/conversation-status.ts";
import { MoveToProjectDialog } from "../projects/move-to-project-dialog.tsx";
import { groupByDate } from "./date-groups.ts";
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
	onRegenerateTitle: (conversation: ConversationSummary) => void;
	onRename: (conversation: ConversationSummary) => void;
	onMove: (conversation: ConversationSummary) => void;
	onRemoveFromProject: (conversation: ConversationSummary) => void;
	onDelete: (conversation: ConversationSummary) => void;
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
				<DropdownMenuContent align="start">
					<DropdownMenuItem onSelect={() => onRename(conversation)}>
						Rename…
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={regeneratingTitle}
						onSelect={() => onRegenerateTitle(conversation)}
					>
						Regenerate title
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onMove(conversation)}>
						Move to project…
					</DropdownMenuItem>
					{conversation.projectId !== null && (
						<DropdownMenuItem
							onSelect={() => onRemoveFromProject(conversation)}
						>
							Remove from project
						</DropdownMenuItem>
					)}
					<DropdownMenuItem
						variant="destructive"
						onSelect={() => onDelete(conversation)}
					>
						Delete
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</li>
	);
}

function ConversationItems({
	onRename,
	onMove,
}: {
	onRename: (conversation: ConversationSummary) => void;
	onMove: (conversation: ConversationSummary) => void;
}) {
	const list = usePagedQuery(conversationListQuery);
	const remove = useDeleteConversation();
	const titles = useTitleRegeneration();
	const projects = useQuery(projectListQuery);
	const projectNames = new Map(projects.data?.map((p) => [p.id, p.name]));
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
	const matchRoute = useMatchRoute();
	const openMatch = matchRoute({ to: "/c/$conversationId" });
	const openId = openMatch === false ? undefined : openMatch.conversationId;
	const sentinel = useRef<HTMLDivElement>(null);
	const { items, hasNextPage, isError, loadingMore, loadMore } = list;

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
			message="Could not load conversations"
			error={list.error}
			className="px-2 text-xs"
		/>
	);
	if (items === undefined) return loadError;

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
								onRename={onRename}
								onMove={onMove}
								onRemoveFromProject={({ id, title }) =>
									removeFromProject.mutate({ id, title, projectId: null })
								}
								onDelete={(conversation) => remove.mutate(conversation)}
							/>
						))}
					</ul>
				</section>
			))}
			<div ref={sentinel} />
			{loadError}
			<LoadMoreButton list={list} variant="ghost" size="sm" />
		</div>
	);
}

// The list with the dialogs its menus open, which stay whatever the list shows.
export function ConversationList() {
	// The dialogs tell of errors.
	const rename = useAppMutation({ ...renameConversation, failureTitle: null });
	const move = useAppMutation({ ...moveConversation, failureTitle: null });
	const [renaming, setRenaming] = useState<ConversationSummary | null>(null);
	const [moving, setMoving] = useState<ConversationSummary | null>(null);
	return (
		<>
			<ConversationItems onRename={setRenaming} onMove={setMoving} />
			{renaming !== null && (
				<RenameDialog
					title="Rename conversation"
					description="Set the title of this conversation."
					label="Title"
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
		</>
	);
}
