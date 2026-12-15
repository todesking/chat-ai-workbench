import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronDown, Trash2 } from "lucide-react";
import type { MouseEvent } from "react";
import type { GenerationSummary } from "../../lib/api-types.ts";
import {
	conversationLink,
	formatElapsed,
	formatTimestamp,
} from "../../lib/generation-details.ts";
import {
	formatTokens,
	type GenerationListSearch,
	type GenerationStatus,
} from "../../lib/generation-list.ts";
import { UNTITLED } from "../conversations/conversation-list.tsx";
import { Button } from "../ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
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

// Columns hidden on narrow screens.
const OPTIONAL_COLUMN = "hidden lg:table-cell";

export type FilterChange = Partial<
	Pick<GenerationListSearch, "conversationId" | "provider" | "model">
>;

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
					<span className="truncate">{g.model}</span>{" "}
					<span className="truncate text-muted-foreground">
						({providerName})
					</span>
					<ChevronDown />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start">
				<DropdownMenuItem
					onSelect={() => onFilter({ provider: g.provider, model: g.model })}
				>
					Filter by this model
				</DropdownMenuItem>
				<DropdownMenuItem onSelect={() => onFilter({ provider: g.provider })}>
					Filter by provider {providerName}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ConversationMenu({
	generation: g,
	onFilter,
}: {
	generation: GenerationSummary;
	onFilter: (change: FilterChange) => void;
}) {
	const title = g.conversationTitle ?? UNTITLED;
	const link = conversationLink(g);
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
			<DropdownMenuContent align="start">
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
		<Table aria-label="Generations">
			<TableHeader>
				<TableRow>
					<TableHead>Started</TableHead>
					<TableHead>Status</TableHead>
					<TableHead className={OPTIONAL_COLUMN}>Purpose</TableHead>
					<TableHead>Model</TableHead>
					<TableHead>Conversation</TableHead>
					<TableHead className={OPTIONAL_COLUMN}>Tokens</TableHead>
					<TableHead>Duration</TableHead>
					<TableHead className={OPTIONAL_COLUMN}>Attempts</TableHead>
					<TableHead className={OPTIONAL_COLUMN}>Output</TableHead>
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
							>
								{formatTimestamp(g.startedAt)}
							</Link>
						</TableCell>
						<TableCell className={STATUS_CLASS[g.status]}>{g.status}</TableCell>
						<TableCell className={OPTIONAL_COLUMN}>{g.purpose}</TableCell>
						<TableCell className="max-w-56">
							<ModelMenu
								generation={g}
								providerName={providerName(g.provider)}
								onFilter={onFilter}
							/>
						</TableCell>
						<TableCell className="max-w-64">
							<ConversationMenu generation={g} onFilter={onFilter} />
						</TableCell>
						<TableCell className={OPTIONAL_COLUMN}>
							{formatTokens(g.usage)}
						</TableCell>
						<TableCell>{formatElapsed(g.startedAt, g.finishedAt)}</TableCell>
						<TableCell className={OPTIONAL_COLUMN}>
							{g.attemptCount >= 2 ? g.attemptCount : ""}
						</TableCell>
						<TableCell
							className={cn(OPTIONAL_COLUMN, "max-w-80 truncate")}
							title={g.outputPreview ?? undefined}
						>
							{g.outputPreview ?? ""}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}
