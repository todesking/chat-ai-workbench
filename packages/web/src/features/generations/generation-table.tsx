import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronDown, Trash2 } from "lucide-react";
import type { MouseEvent } from "react";
import type { GenerationListSearch } from "../../api/generation-list.ts";
import type { GenerationSummary } from "../../api/types.ts";
import { Button } from "../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../../components/ui/table.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { formatShortTimestamp, formatTimestamp } from "../../lib/format.ts";
import {
	SIDEBAR_INLINE_QUERY,
	useMediaQuery,
} from "../../lib/use-media-query.ts";
import {
	conversationLink,
	formatElapsed,
	formatInOutTokens,
} from "./generation-details.ts";
import { GENERATION_STATUS, PURPOSE_LABELS } from "./generation-status.ts";
import { rowClick } from "./row-click.ts";

// Columns are left out by the width there is for the table. The text columns
// share what the others leave, in the proportions given (100% in all at any
// width) and whatever their contents: `max-w-0` lets them get narrower than
// their text. Those with a menu leave their inset to its button, whose text
// is then below the heading.
const COLUMN = {
	purpose: "hidden @2xl:table-cell",
	model: "hidden w-1/2 max-w-0 @md:table-cell @4xl:w-7/20",
	// Without the conversations, it takes their share too.
	modelAlone: "hidden w-full max-w-0 @md:table-cell @4xl:w-3/5",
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

// Goes in a flex row. Each may take half of the room, and what the other leaves.
function ModelName({ model, provider }: { model: string; provider: string }) {
	return (
		<>
			<span className="max-w-fit flex-1 truncate">{model}</span>{" "}
			<span className="max-w-fit flex-1 truncate text-muted-foreground">
				({provider})
			</span>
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
					<ModelName model={g.model} provider={providerName} />
					<ChevronDown />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="max-w-xs">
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
				className="max-w-xs"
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

export type GenerationTableProps = {
	generations: GenerationSummary[];
	// The filters of the list's page. Without them, the generations are those of
	// one conversation, which is not shown, and links too open them by `onOpen`.
	filters?: {
		search: GenerationListSearch;
		onChange: (change: FilterChange) => void;
	};
	// How a provider ID is shown.
	providerName: (id: string) => string;
	onOpen: (id: string) => void;
};

export function GenerationTable({
	generations,
	filters,
	providerName,
	onOpen,
}: GenerationTableProps) {
	const modelColumn = filters ? COLUMN.model : COLUMN.modelAlone;
	// Leaves the clicks that open a link elsewhere, as in a new tab, to the
	// browser.
	const openInstead = (event: MouseEvent, id: string) => {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return;
		}
		event.preventDefault();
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
						<TableHead className={modelColumn}>Model</TableHead>
						{filters && (
							<TableHead className={COLUMN.conversation}>
								Conversation
							</TableHead>
						)}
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
							data-generation-id={g.id}
							className="cursor-pointer"
							onClick={rowClick(() => onOpen(g.id))}
						>
							<TableCell>
								<Link
									to="/generations/$generationId"
									params={{ generationId: g.id }}
									state={{ generationListSearch: filters?.search }}
									onClick={
										filters ? undefined : (event) => openInstead(event, g.id)
									}
									className="underline-offset-4 hover:underline"
									title={formatTimestamp(g.startedAt)}
								>
									{formatShortTimestamp(g.startedAt)}
								</Link>
							</TableCell>
							<TableCell className={GENERATION_STATUS[g.status].className}>
								{GENERATION_STATUS[g.status].label}
							</TableCell>
							<TableCell className={COLUMN.purpose}>
								{PURPOSE_LABELS[g.purpose]}
							</TableCell>
							{filters ? (
								<>
									<TableCell className={cn(modelColumn, "pr-1 pl-0")}>
										<ModelMenu
											generation={g}
											providerName={providerName(g.provider)}
											onFilter={filters.onChange}
										/>
									</TableCell>
									<TableCell className={cn(COLUMN.conversation, "pr-1 pl-0")}>
										<ConversationMenu
											generation={g}
											providerName={providerName(g.provider)}
											onFilter={filters.onChange}
										/>
									</TableCell>
								</>
							) : (
								<TableCell
									className={modelColumn}
									title={`${providerName(g.provider)} / ${g.model}`}
								>
									<div className="flex gap-1">
										<ModelName
											model={g.model}
											provider={providerName(g.provider)}
										/>
									</div>
								</TableCell>
							)}
							<TableCell className={COLUMN.tokens}>
								{formatInOutTokens(g.usage)}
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
