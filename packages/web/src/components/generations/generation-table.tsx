import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronDown, Trash2 } from "lucide-react";
import type { MouseEvent } from "react";
import type { GenerationSummary } from "../../lib/api-types.ts";
import {
	conversationLink,
	formatElapsed,
	formatShortTimestamp,
	formatTimestamp,
} from "../../lib/generation-details.ts";
import {
	formatTokens,
	type GenerationListSearch,
	type GenerationStatus,
} from "../../lib/generation-list.ts";
import {
	SIDEBAR_INLINE_QUERY,
	useMediaQuery,
} from "../../lib/use-media-query.ts";
import { UNTITLED } from "../conversations/conversation-list.tsx";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table.tsx";

const STATUS_CLASS: Record<GenerationStatus, string> = {
	running: "text-warning",
	complete: "text-foreground",
	error: "text-destructive",
	aborted: "text-muted-foreground",
};

// Columns are left out by the width there is for the table. The text columns
// share what the others leave, in the proportions given (100% in all at any
// width) and whatever their contents: `max-w-0` lets them get narrower than
// their text. Those with a menu leave their inset to its button, whose text
// is then below the heading.
const COLUMN = {
	purpose: "hidden @2xl:table-cell",
	model: "hidden w-1/2 max-w-0 @md:table-cell @4xl:w-7/20",
	conversation: "w-full max-w-0 @md:w-1/2 @4xl:w-1/4",
	tokens: "hidden @4xl:table-cell",
	duration: "hidden @xl:table-cell",
	attempts: "hidden @5xl:table-cell",
	output: "hidden w-2/5 max-w-0 truncate @4xl:table-cell",
};

export type FilterChange = Partial<
	Pick<GenerationListSearch, "conversationId" | "provider" | "model">
>;

function ModelFilterItems({
	generation: g,
	providerName,
	onFilter,
}: {
	generation: GenerationSummary;
	providerName: string;
	onFilter: (change: FilterChange) => void;
}) {
	return (
		<>
			<DropdownMenuItem
				onSelect={() => onFilter({ provider: g.provider, model: g.model })}
			>
				Filter by this model
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => onFilter({ provider: g.provider })}>
				Filter by provider {providerName}
			</DropdownMenuItem>
		</>
	);
}

function ModelMenu({
	generation: g,
	providerName,
	onFilter,
}: {
	generation: GenerationSummary;
	providerName: string;
	onFilter: (change: FilterChange) => void;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					className="max-w-full min-w-0"
					title={`${providerName} / ${g.model}`}
				>
					{/* Each may take half of the room, and what the other leaves. */}
					<span className="max-w-fit flex-1 truncate">{g.model}</span>{" "}
					<span className="max-w-fit flex-1 truncate text-muted-foreground">
						({providerName})
					</span>
					<ChevronDown />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-auto max-w-xs">
				<ModelFilterItems
					generation={g}
					providerName={providerName}
					onFilter={onFilter}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ConversationMenu({
	generation: g,
	providerName,
	onFilter,
}: {
	generation: GenerationSummary;
	providerName: string;
	onFilter: (change: FilterChange) => void;
}) {
	const title = g.conversationTitle ?? UNTITLED;
	const link = conversationLink(g);
	// Beside the sidebar, the table always has room for the model column.
	const hasModelColumn = useMediaQuery(SIDEBAR_INLINE_QUERY);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					className="max-w-full min-w-0"
					title={title}
				>
					<span
						className={
							g.conversationTitle === null
								? "truncate text-muted-foreground"
								: "truncate"
						}
					>
						{title}
					</span>
					{g.conversationDeleted && (
						<Trash2
							aria-label="In the trash"
							className="text-muted-foreground"
						/>
					)}
					<ChevronDown />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				collisionPadding={8}
				className="w-auto max-w-xs"
			>
				<DropdownMenuItem
					onSelect={() => onFilter({ conversationId: g.conversationId })}
				>
					Filter by this conversation
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link
						to="/c/$conversationId"
						params={{ conversationId: link.conversationId }}
						search={link.search}
					>
						Open conversation
					</Link>
				</DropdownMenuItem>
				{!hasModelColumn && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel className="wrap-break-word">
							{g.model} ({providerName})
						</DropdownMenuLabel>
						<ModelFilterItems
							generation={g}
							providerName={providerName}
							onFilter={onFilter}
						/>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function GenerationTable({
	generations,
	search,
	providerName,
	onOpen,
	onFilter,
}: {
	generations: GenerationSummary[];
	search: GenerationListSearch;
	// How a provider ID is shown.
	providerName: (id: string) => string;
	onOpen: (id: string) => void;
	onFilter: (change: FilterChange) => void;
}) {
	// Clicks on the row's own links and menus (whose content is portalled out
	// of the row) do not open the generation, nor does selecting text.
	const rowClick = (id: string) => (event: MouseEvent<HTMLElement>) => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		if (!event.currentTarget.contains(target)) return;
		if (target.closest("a, button") !== null) return;
		if (window.getSelection()?.type === "Range") return;
		onOpen(id);
	};
	return (
		<div className="@container">
			<Table aria-label="Generations">
				<TableHeader>
					<TableRow>
						<TableHead>Started</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className={COLUMN.purpose}>Purpose</TableHead>
						<TableHead className={COLUMN.model}>Model</TableHead>
						<TableHead className={COLUMN.conversation}>Conversation</TableHead>
						<TableHead className={COLUMN.tokens}>Tokens</TableHead>
						<TableHead className={COLUMN.duration}>Duration</TableHead>
						<TableHead className={COLUMN.attempts}>Attempts</TableHead>
						<TableHead className={COLUMN.output}>Output</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{generations.map((g) => (
						// Keyboard users open the generation through the link in the
						// first cell.
						<TableRow
							key={g.id}
							className="cursor-pointer"
							onClick={rowClick(g.id)}
						>
							<TableCell>
								<Link
									to="/generations/$generationId"
									params={{ generationId: g.id }}
									state={{ generationListSearch: search }}
									className="underline-offset-4 hover:underline"
									title={formatTimestamp(g.startedAt)}
								>
									{formatShortTimestamp(g.startedAt)}
								</Link>
							</TableCell>
							<TableCell className={STATUS_CLASS[g.status]}>
								{g.status}
							</TableCell>
							<TableCell className={COLUMN.purpose}>{g.purpose}</TableCell>
							<TableCell className={cn(COLUMN.model, "pr-1 pl-0")}>
								<ModelMenu
									generation={g}
									providerName={providerName(g.provider)}
									onFilter={onFilter}
								/>
							</TableCell>
							<TableCell className={cn(COLUMN.conversation, "pr-1 pl-0")}>
								<ConversationMenu
									generation={g}
									providerName={providerName(g.provider)}
									onFilter={onFilter}
								/>
							</TableCell>
							<TableCell className={COLUMN.tokens}>
								{formatTokens(g.usage)}
							</TableCell>
							<TableCell className={COLUMN.duration}>
								{formatElapsed(g.startedAt, g.finishedAt)}
							</TableCell>
							<TableCell className={COLUMN.attempts}>
								{g.attemptCount >= 2 ? g.attemptCount : ""}
							</TableCell>
							<TableCell
								className={COLUMN.output}
								title={g.outputPreview ?? undefined}
							>
								{g.outputPreview ?? ""}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
