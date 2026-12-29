import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	Activity,
	ChevronRight,
	FolderClosed,
	List,
	Search,
} from "lucide-react";
import type { ComponentType, Ref } from "react";
import { projectQuery } from "../../api/queries.ts";
import type { ConversationDetail } from "../../api/types.ts";
import { FilterChip } from "../../components/common/filter-chip.tsx";
import { IconTooltip } from "../../components/common/icon-tooltip.tsx";
import { Button } from "../../components/ui/button.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { withoutSearchHit } from "./conversation-search.ts";

// The project a conversation is in, linking to the project's page; nothing
// until the project is loaded.
function ProjectCrumb({ projectId }: { projectId: string }) {
	const project = useQuery(projectQuery(projectId));
	if (project.data === undefined) return null;
	return (
		<>
			<Link
				to="/p/$projectId"
				params={{ projectId }}
				className="flex max-w-1/3 shrink-0 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:underline"
				title={project.data.name}
			>
				<FolderClosed
					aria-hidden
					className="size-4 shrink-0 text-muted-foreground"
				/>
				<span className="min-w-0 truncate">{project.data.name}</span>
			</Link>
			<ChevronRight
				aria-hidden
				className="size-4 shrink-0 text-muted-foreground"
			/>
		</>
	);
}

// Where the conversation was imported from. A click selects the whole ID, also
// where it is cut off.
function ImportSource({
	source,
}: {
	source: NonNullable<ConversationDetail["source"]>;
}) {
	const service = source.service === "chatgpt" ? "ChatGPT" : source.service;
	const label = `Imported from ${service} · `;
	return (
		<p
			className="order-1 -mt-1.5 basis-full truncate text-xs text-muted-foreground"
			title={`${label}${source.id}`}
		>
			{label}
			<span className="select-all">{source.id}</span>
		</p>
	);
}

function GenerationsLink({ conversationId }: { conversationId: string }) {
	return (
		<IconTooltip label="Generations">
			<Button asChild variant="ghost" size="icon-sm">
				<Link
					to="/generations"
					search={{ conversationId }}
					aria-label="Generations"
				>
					<Activity />
				</Link>
			</Button>
		</IconTooltip>
	);
}

// Shows the operations on the conversation, given from outside the feature.
export type ConversationMenuType = ComponentType<{
	conversation: ConversationDetail;
}>;

// The sticky header of the main thread, which fades out into it below (no higher
// than the space `scroll-below-header` leaves). Where the thread is narrow, the
// search goes to a line of its own, to leave the first one to the title.
export function ConversationHeader({
	ref,
	conversation,
	searchQuery,
	tocPressed,
	onToggleToc,
	menu: Menu,
}: {
	ref: Ref<HTMLElement>;
	conversation: ConversationDetail;
	// The search the conversation was opened from.
	searchQuery: string | undefined;
	tocPressed: boolean;
	onToggleToc: () => void;
	menu: ConversationMenuType;
}) {
	const navigate = useNavigate();
	// Drops the search (`hit` and `q`) from the URL.
	const clearSearch = () =>
		void navigate({
			to: "/c/$conversationId",
			params: { conversationId: conversation.id },
			search: withoutSearchHit,
			replace: true,
		});

	return (
		<header
			ref={ref}
			className="@container sticky top-0 z-10 bg-background px-6 py-3 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-4 after:bg-linear-to-b after:from-background after:to-transparent"
		>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2 @max-md:gap-x-2">
				<div className="flex min-w-0 flex-1 items-center gap-2 @max-md:gap-1">
					{conversation.projectId !== null && (
						<ProjectCrumb projectId={conversation.projectId} />
					)}
					<h1 className="min-w-0 flex-1 truncate text-xl font-semibold">
						{conversation.title ?? UNTITLED}
					</h1>
				</div>
				{conversation.source !== null && (
					<ImportSource source={conversation.source} />
				)}
				{searchQuery !== undefined && (
					<div className="max-w-1/3 min-w-0 @max-2xl:order-last @max-2xl:max-w-full @max-2xl:basis-full">
						<FilterChip
							icon={
								<Search className="size-3 shrink-0 text-muted-foreground" />
							}
							value={`Search: ${searchQuery}`}
							removeLabel="Clear search"
							onRemove={clearSearch}
						/>
					</div>
				)}
				<div className="flex shrink-0 items-center gap-1">
					<IconTooltip label="Table of contents">
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Table of contents"
							aria-pressed={tocPressed}
							onClick={onToggleToc}
						>
							<List />
						</Button>
					</IconTooltip>
					<GenerationsLink conversationId={conversation.id} />
					<Menu conversation={conversation} />
				</div>
			</div>
		</header>
	);
}
