import type { SearchSegment } from "@caw/shared";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import type { SearchHit, SearchItem } from "../../lib/api-types.ts";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { searchHitLink, searchTitleLink } from "../../lib/search-page.ts";

const ROLE_LABELS: Record<SearchHit["role"], string> = {
	user: "User",
	assistant: "Assistant",
};

const BRANCH_LABELS: Record<SearchHit["branch"], string | null> = {
	active: null,
	other: "Other branch",
	aside: "Aside",
};

function formatUpdatedAt(ms: number): string {
	return new Date(ms).toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

export function Highlighted({ segments }: { segments: SearchSegment[] }) {
	return segments.map((segment, index) =>
		segment.match ? (
			// biome-ignore lint/suspicious/noArrayIndexKey: segments never move
			<mark key={index} className="rounded-xs bg-search-match text-foreground">
				{segment.text}
			</mark>
		) : (
			// biome-ignore lint/suspicious/noArrayIndexKey: segments never move
			<Fragment key={index}>{segment.text}</Fragment>
		),
	);
}

function Badge({ children }: { children: ReactNode }) {
	return (
		<span className="rounded-full border border-border bg-muted px-2 text-xs text-muted-foreground">
			{children}
		</span>
	);
}

function HitSnippet({
	conversationId,
	hit,
	q,
}: {
	conversationId: string;
	hit: SearchHit;
	q: string;
}) {
	const branch = BRANCH_LABELS[hit.branch];
	return (
		<li>
			<Link
				{...searchHitLink(conversationId, hit, q)}
				className="flex flex-col gap-1 rounded-md px-2 py-1.5 text-sm hover:bg-accent"
			>
				<span className="flex items-center gap-2 text-xs text-muted-foreground">
					<span className="font-medium">{ROLE_LABELS[hit.role]}</span>
					{branch !== null && <Badge>{branch}</Badge>}
				</span>
				<span className="break-words">
					<Highlighted segments={hit.segments} />
				</span>
			</Link>
		</li>
	);
}

export function SearchResult({ item, q }: { item: SearchItem; q: string }) {
	const { conversation, title, hitCount, hits } = item;
	const more = hitCount - hits.length;
	return (
		<li className="flex flex-col gap-2 rounded-lg border border-border p-3">
			<div className="flex flex-col gap-0.5 px-2">
				<h2 className="text-base font-semibold break-words">
					<Link
						{...searchTitleLink(conversation.id, q)}
						className="hover:underline"
					>
						{title === null ? (
							(conversation.title ?? UNTITLED)
						) : (
							<Highlighted segments={title} />
						)}
					</Link>
				</h2>
				<p className="flex gap-2 text-xs text-muted-foreground">
					<time dateTime={new Date(conversation.updatedAt).toISOString()}>
						{formatUpdatedAt(conversation.updatedAt)}
					</time>
					{hitCount > 0 && (
						<span>
							{hitCount === 1 ? "1 hit" : `${hitCount.toLocaleString()} hits`}
						</span>
					)}
				</p>
			</div>
			{hits.length > 0 && (
				<ul aria-label="Hits" className="flex flex-col">
					{hits.map((hit) => (
						<HitSnippet
							key={hit.messageId}
							conversationId={conversation.id}
							hit={hit}
							q={q}
						/>
					))}
				</ul>
			)}
			{more > 0 && (
				<p className="px-2 text-xs text-muted-foreground">
					+{more.toLocaleString()} more
				</p>
			)}
		</li>
	);
}
