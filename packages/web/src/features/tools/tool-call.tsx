import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronRight, ExternalLink, LoaderCircle, Wrench } from "lucide-react";
import { type ReactNode, Suspense, useMemo, useState } from "react";
import { blobUrl } from "../../api/blob-url.ts";
import { blobTextQuery } from "../../api/queries.ts";
import type { TokenEstimate } from "../../api/types.ts";
import { JsonView } from "../../components/common/json-view.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { toolResultSources } from "../../components/markdown/citation-sources.ts";
import { LazyMarkdown } from "../../components/markdown/lazy.ts";
import { Button } from "../../components/ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../../components/ui/collapsible.tsx";
import { OutputView } from "./output-view.tsx";
import { withReadableMarkers } from "./readable-markers.ts";
import { TokenCount, WithTokens } from "./token-count.tsx";
import { sumTokens } from "./token-estimate.ts";
import {
	isHttpUrl,
	isMarkdownMediaType,
	type ToolCallPart,
	type ToolResultPart,
	type ToolStatus,
	toolStatus,
	toolSummary,
	webSearchSources,
} from "./tool-parts.ts";
import { UrlLink } from "./url-link.tsx";

export function ToolStatusLabel({
	status,
	count,
}: {
	status: ToolStatus;
	count?: number;
}) {
	switch (status) {
		case "running":
			return (
				<span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
					<LoaderCircle className="size-3 animate-spin" />
					Running
				</span>
			);
		case "error":
			return (
				<span className="shrink-0 text-xs font-medium text-destructive">
					{count === undefined ? "Error" : `Error ×${count}`}
				</span>
			);
		case "aborted":
			return (
				<span className="shrink-0 text-xs font-medium text-warning">
					Aborted
				</span>
			);
		case "complete":
			return <span className="shrink-0 text-xs text-success">Done</span>;
	}
}

function Section({
	heading,
	tokens,
	children,
}: {
	heading: string;
	tokens?: TokenEstimate | null;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1">
			<WithTokens estimate={tokens}>
				<h4 className="text-xs font-semibold text-muted-foreground">
					{heading}
				</h4>
			</WithTokens>
			{children}
		</div>
	);
}

const NO_SOURCES: NonNullable<ToolResultPart["sources"]> = [];

// Fetched once the call is expanded (the content is mounted only when open).
function BlobText({
	hash,
	mediaType,
	sources = NO_SOURCES,
}: {
	hash: string;
	mediaType: string;
	// Of the citation markers in the text.
	sources: ToolResultPart["sources"];
}) {
	const text = useQuery(blobTextQuery(hash));
	const sourceMap = useMemo(() => toolResultSources(sources), [sources]);
	if (text.isPending) {
		return <p className="text-xs text-muted-foreground">Loading…</p>;
	}
	if (text.isError) {
		return (
			<LoadError
				message="Could not load the body"
				error={text.error}
				className="text-xs"
			/>
		);
	}
	return (
		<section aria-label="Body">
			{isMarkdownMediaType(mediaType) ? (
				<div className="max-h-96 overflow-y-auto rounded-md border border-border p-3">
					<Suspense
						fallback={<p className="text-xs text-muted-foreground">Loading…</p>}
					>
						<LazyMarkdown
							source={text.data}
							diagrams={false}
							// Tool bodies escape plain brackets, such as `\[note 2\]`.
							mathDelimiters={false}
							sources={sourceMap}
							className="markdown-compact"
						/>
					</Suspense>
				</div>
			) : (
				<pre className="max-h-96 overflow-y-auto rounded-md bg-code-background p-3 font-mono text-xs break-words whitespace-pre-wrap">
					{withReadableMarkers(text.data)}
				</pre>
			)}
		</section>
	);
}

function SourceList({ urls }: { urls: readonly string[] }) {
	return (
		<ul className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border border-border p-3 text-xs">
			{urls.map((url, index) => (
				// A recorded result never changes.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<li key={index} className="wrap-anywhere">
					{isHttpUrl(url) ? <UrlLink url={url} /> : url}
				</li>
			))}
		</ul>
	);
}

// A tool call with its result, collapsed to the tool's name, a summary and
// the status. `generating` tells whether the reply is still being written.
// `tokens`, the estimated tokens of the call and of the result (null: not
// counted), are shown, added up, in the collapsed line (unless `totalAbove`:
// a heading above gives the same total) and each in its section.
export function ToolCall({
	call,
	result,
	generating,
	tokens,
	totalAbove = false,
}: {
	call: ToolCallPart;
	result: ToolResultPart | undefined;
	generating: boolean;
	tokens?: { call: TokenEstimate | null; result: TokenEstimate | null };
	totalAbove?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const status = toolStatus(result, generating);
	const summary = toolSummary(call, result, generating);
	const sources = webSearchSources(call, result) ?? [];
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			className="rounded-md border border-border"
		>
			<CollapsibleTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className={cn(
						"h-auto min-h-7 w-full items-start justify-start py-1.25 text-left font-normal whitespace-normal",
						open && "rounded-b-none",
					)}
				>
					<ChevronRight className={cn("mt-px", open && "rotate-90")} />
					<Wrench className="mt-px text-muted-foreground" />
					{/* Items that do not fit move to further lines; a narrow row always
					    starts a second line after the title. */}
					<span className="@container flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
						<span className="min-w-0 font-mono break-words">
							{call.toolName}
						</span>
						{summary?.title != null && (
							<span className="max-w-max min-w-0 grow-999 basis-40 truncate">
								{summary.title}
							</span>
						)}
						<span aria-hidden="true" className="basis-full @lg:hidden" />
						{summary?.url != null && (
							<span className="max-w-max min-w-0 grow basis-24 truncate text-muted-foreground">
								{summary.url}
							</span>
						)}
						{summary?.detail != null && (
							<span className="max-w-full shrink-0 text-muted-foreground">
								{summary.detail}
							</span>
						)}
						<span className="ml-auto flex max-w-full flex-wrap justify-end gap-x-1">
							{call.origin === "app" && (
								<span
									className="shrink-0 text-xs text-muted-foreground"
									title="Fetched by the app before the model was called"
								>
									Auto-fetched
								</span>
							)}
							{summary?.cached && (
								<span
									className="shrink-0 text-xs text-muted-foreground"
									title={
										summary.fetchedAt === null
											? "Used a cached result"
											: `Used a cached result from ${summary.fetchedAt}`
									}
								>
									Cached
								</span>
							)}
							{summary?.kagiExtract != null && (
								<span
									className="shrink-0 text-xs text-muted-foreground"
									title={summary.kagiExtract}
								>
									Kagi Extract
								</span>
							)}
							<TokenCount
								estimate={
									tokens === undefined || totalAbove
										? null
										: sumTokens([tokens.call, tokens.result])
								}
							/>
						</span>
					</span>
					<ToolStatusLabel status={status} />
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-3 border-t border-border p-3">
				{call.providerExecuted && (
					<p className="text-xs text-muted-foreground">
						Run by the provider. The text it read is not recorded.
					</p>
				)}
				{sources.length > 0 && (
					<Section heading="Search results">
						<SourceList urls={sources} />
					</Section>
				)}
				<Section heading="Input" tokens={tokens?.call}>
					<JsonView label="Input" value={call.input} />
				</Section>
				{result !== undefined && (
					<Section heading="Output" tokens={tokens?.result}>
						<OutputView label="Output" value={result.output} />
					</Section>
				)}
				{result?.body !== undefined && (
					<Section heading="Body">
						<BlobText
							hash={result.body.blobHash}
							mediaType={result.body.mediaType}
							sources={result.sources}
						/>
					</Section>
				)}
				{result?.raw !== undefined && (
					<Button
						variant="link"
						size="xs"
						className="h-auto min-h-6 max-w-full shrink self-start px-0 text-left wrap-anywhere whitespace-normal"
						asChild
					>
						<a
							href={blobUrl(result.raw.blobHash)}
							target="_blank"
							rel="noreferrer"
						>
							Open the raw response ({result.raw.mediaType})
							<ExternalLink />
						</a>
					</Button>
				)}
			</CollapsibleContent>
		</Collapsible>
	);
}
