import type { SourcePart } from "@caw/core/shared";
import { cn } from "cn";
import {
	formatPublishedAt,
	hostnameOf,
	resolveCitation,
	type SourceMap,
} from "../../lib/citations.ts";
import { Button } from "../ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { CITATION_ATTRIBUTE } from "./citations.ts";

function SourceItem({ source }: { source: SourcePart }) {
	const title = source.title ?? source.url ?? source.sourceId;
	const site =
		source.attribution ??
		(source.url === undefined ? undefined : hostnameOf(source.url));
	return (
		<li className="flex min-w-0 flex-col gap-0.5">
			{source.url === undefined ? (
				<span className="font-medium break-words">{title}</span>
			) : (
				<a
					href={source.url}
					target="_blank"
					rel="noopener noreferrer"
					className="font-medium break-words text-primary underline-offset-4 hover:underline"
				>
					{title}
				</a>
			)}
			{(site !== undefined || source.publishedAt !== undefined) && (
				<p className="text-xs text-muted-foreground">
					{site}
					{site !== undefined && source.publishedAt !== undefined && " · "}
					{source.publishedAt !== undefined && (
						<time dateTime={new Date(source.publishedAt).toISOString()}>
							{formatPublishedAt(source.publishedAt)}
						</time>
					)}
				</p>
			)}
			{source.url !== undefined && (
				<p className="text-xs break-all text-muted-foreground">{source.url}</p>
			)}
			{source.snippet !== undefined && (
				<p className="line-clamp-4 text-xs break-words">{source.snippet}</p>
			)}
		</li>
	);
}

// A `cite` marker of a message's text: the name of its first source (with the
// number of the others and the locator), opening the list of its sources. A
// marker whose sources are not in the message shows their ids.
export function CitationChip({
	sourceIds,
	locator,
	sources,
	attributes,
}: {
	sourceIds: readonly string[];
	locator: string | undefined;
	sources: SourceMap;
	// The source position attributes of the marker.
	attributes: Record<string, string>;
}) {
	const { found, missing, label } = resolveCitation(sourceIds, sources);
	const resolved = found.length > 0;
	return (
		<span
			{...{ [CITATION_ATTRIBUTE]: "" }}
			{...attributes}
			className="mx-0.5 inline-block"
		>
			<Popover>
				<PopoverTrigger asChild>
					<Button
						variant={resolved ? "secondary" : "ghost"}
						size="chip"
						aria-label={`Citation: ${label}${locator === undefined ? "" : ` (${locator})`}`}
						className={cn(
							!resolved && "border-dashed border-border text-muted-foreground",
						)}
					>
						<span className="max-w-48 truncate">{label}</span>
						{locator !== undefined && (
							<span className="text-muted-foreground">{locator}</span>
						)}
					</Button>
				</PopoverTrigger>
				<PopoverContent align="start" className="w-80 overflow-y-auto">
					<ul aria-label="Sources" className="flex flex-col gap-3">
						{found.map((source) => (
							<SourceItem key={source.sourceId} source={source} />
						))}
						{missing.map((id) => (
							<li key={id} className="text-xs text-muted-foreground">
								Source not found: <span className="font-mono">{id}</span>
							</li>
						))}
					</ul>
				</PopoverContent>
			</Popover>
		</span>
	);
}
