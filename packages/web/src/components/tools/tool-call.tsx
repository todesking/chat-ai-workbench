import { useQuery } from "@tanstack/react-query";
import { ChevronRight, ExternalLink, LoaderCircle, Wrench } from "lucide-react";
import { type ReactNode, Suspense, useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import type { TokenEstimate } from "../../lib/api-types.ts";
import { blobTextQuery } from "../../lib/queries.ts";
import { sumTokens } from "../../lib/token-estimates.ts";
import {
	blobUrl,
	isMarkdownMediaType,
	type ToolCallPart,
	type ToolResultPart,
	type ToolStatus,
	toolStatus,
	toolSummary,
} from "../../lib/tool-parts.ts";
import { JsonView } from "../generations/json-view.tsx";
import { TokenCount, WithTokens } from "../generations/token-count.tsx";
import { LazyMarkdown } from "../markdown/lazy.ts";
import { Button } from "../ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible.tsx";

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

// Fetched once the call is expanded (the content is mounted only when open).
function BlobText({ hash, mediaType }: { hash: string; mediaType: string }) {
	const text = useQuery(blobTextQuery(hash));
	if (text.isPending) {
		return <p className="text-xs text-muted-foreground">Loading...</p>;
	}
	if (text.isError) {
		return (
			<p className="text-xs text-destructive">
				Could not load the body: {errorMessage(text.error)}
			</p>
		);
	}
	return (
		<section aria-label="Body">
			{isMarkdownMediaType(mediaType) ? (
				<div className="max-h-96 overflow-y-auto rounded-md border border-border p-3">
					<Suspense
						fallback={
							<p className="text-xs text-muted-foreground">Loading...</p>
						}
					>
						<LazyMarkdown
							source={text.data}
							diagrams={false}
							// Tool bodies escape plain brackets, such as `\[note 2\]`.
							mathDelimiters={false}
							className="markdown-compact"
						/>
					</Suspense>
				</div>
			) : (
				<pre className="max-h-96 overflow-y-auto rounded-md bg-code-background p-3 font-mono text-xs break-words whitespace-pre-wrap">
					{text.data}
				</pre>
			)}
		</section>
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
	const summary = toolSummary(call, result);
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
					className="w-full justify-start font-normal"
				>
					<ChevronRight className={open ? "rotate-90" : undefined} />
					<Wrench className="text-muted-foreground" />
					<span className="shrink-0 font-mono">{call.toolName}</span>
					{summary?.title != null && (
						<span className="min-w-0 truncate">{summary.title}</span>
					)}
					{summary?.url != null && (
						<span className="min-w-0 truncate text-muted-foreground">
							{summary.url}
						</span>
					)}
					{summary?.detail != null && (
						<span className="shrink-0 text-muted-foreground">
							{summary.detail}
						</span>
					)}
					<span className="ml-auto" />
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
					<ToolStatusLabel status={status} />
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-3 border-t border-border p-3">
				<Section heading="Input" tokens={tokens?.call}>
					<JsonView label="Input" value={call.input} />
				</Section>
				{result !== undefined && (
					<Section heading="Output" tokens={tokens?.result}>
						<JsonView label="Output" value={result.output} />
					</Section>
				)}
				{result?.body !== undefined && (
					<Section heading="Body">
						<BlobText
							hash={result.body.blobHash}
							mediaType={result.body.mediaType}
						/>
					</Section>
				)}
				{result?.raw !== undefined && (
					<Button variant="link" size="xs" className="self-start px-0" asChild>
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
