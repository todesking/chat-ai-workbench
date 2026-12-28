import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Activity, ChevronRight, ListTree, Search, X } from "lucide-react";
import type { Ref } from "react";
import { projectQuery } from "../../api/queries.ts";
import type { ConversationDetail } from "../../api/types.ts";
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
				className="max-w-1/3 shrink-0 truncate text-sm text-muted-foreground hover:text-foreground hover:underline @max-xs:max-w-1/4"
				title={project.data.name}
			>
				{project.data.name}
			</Link>
			<ChevronRight
				aria-hidden
				className="size-4 shrink-0 text-muted-foreground"
			/>
		</>
	);
}

// The search a conversation was opened from, with a button that drops it
// (`hit` and `q`) from the URL.
function SearchChip({
	query,
	onClear,
}: {
	query: string;
	onClear: () => void;
}) {
	return (
		<div className="flex w-fit max-w-full items-center gap-1 rounded-md border bg-muted py-0.5 pr-0.5 pl-2 text-xs text-muted-foreground">
			<Search className="size-3 shrink-0" />
			<span className="truncate">Search: {query}</span>
			<IconTooltip label="Clear search">
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label="Clear search"
					onClick={onClear}
				>
					<X />
				</Button>
			</IconTooltip>
		</div>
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

// The sticky header of the main thread. Where the thread is narrow, the
// search goes to a line of its own, to leave the first one to the title.
export function ConversationHeader({
	ref,
	conversation,
	searchQuery,
	tocPressed,
	onToggleToc,
}: {
	ref: Ref<HTMLElement>;
	conversation: Pick<
		ConversationDetail,
		"id" | "title" | "projectId" | "source"
	>;
	// The search the conversation was opened from.
	searchQuery: string | undefined;
	tocPressed: boolean;
	onToggleToc: () => void;
}) {
	const navigate = useNavigate();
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
			className="@container sticky top-0 z-10 bg-background px-6 pt-6 pb-3"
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
						<SearchChip query={searchQuery} onClear={clearSearch} />
					</div>
				)}
				<IconTooltip label="Table of contents">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Table of contents"
						aria-pressed={tocPressed}
						onClick={onToggleToc}
					>
						<ListTree />
					</Button>
				</IconTooltip>
				<GenerationsLink conversationId={conversation.id} />
			</div>
		</header>
	);
}
