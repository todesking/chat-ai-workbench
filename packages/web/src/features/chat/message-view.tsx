import type { GenerationStatus, GenerationUsage } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { providersQuery } from "../../api/queries.ts";
import type { ContentPart, GenerationError, Message } from "../../api/types.ts";
import { TextLink } from "../../components/common/text-link.tsx";
import {
	messageSources,
	type SourceMap,
} from "../../components/markdown/citation-sources.ts";
import { Markdown } from "../../components/markdown/markdown.tsx";
import type { SourceMark } from "../../components/markdown/source-marks.ts";
import { formatDateTime, prettyJson } from "../../lib/format.ts";
import { prefetchFailures } from "../generations/generation-details.ts";
import { GENERATION_STATUS } from "../generations/generation-status.ts";
import { generationErrorLinks } from "../settings/chatgpt.ts";
import { displayGroups, displayItems } from "../tools/tool-parts.ts";
import { ActivityGroup } from "./activity-group.tsx";
import { type AsideList, AsideListMenu } from "./aside/aside-list.tsx";
import { asideMarks } from "./aside/aside-marks.ts";
import { CompactionDivider } from "./compaction-divider.tsx";
import { MessageAttachment } from "./composer/attachments.tsx";
import { runningGeneration } from "./conversation-status.ts";
import { ElidedToolResults } from "./elided-tool-results.tsx";
import type { LiveGeneration } from "./generation-events.ts";
import { type MessageAction, MessageActionBar } from "./message-action-bar.tsx";
import { messageFiles, messageText } from "./message-text.ts";
import { SiblingSwitcher } from "./sibling-switcher.tsx";

export type SiblingNavigation = {
	index: number;
	count: number;
	onSelect: (index: number) => void;
};

type Controls = {
	siblings?: SiblingNavigation;
	actions?: readonly MessageAction[];
	// The asides opened from a reply.
	asides?: AsideList;
};

// The content as currently shown: the live state while streaming.
export function displayedContent(
	message: Message,
	live: LiveGeneration | undefined,
): Message["content"] {
	return runningGeneration(message) !== null && live !== undefined
		? live.content
		: message.content;
}

function Toolbar({ siblings, actions, asides }: Controls) {
	return (
		<div className="ml-auto flex flex-wrap items-center justify-end gap-1">
			{asides !== undefined && <AsideListMenu {...asides} />}
			{siblings !== undefined && <SiblingSwitcher {...siblings} />}
			{actions !== undefined && <MessageActionBar actions={actions} />}
		</div>
	);
}

function MessageTime({ createdAt }: { createdAt: number }) {
	return (
		<time
			dateTime={new Date(createdAt).toISOString()}
			className="whitespace-nowrap"
		>
			{formatDateTime(createdAt)}
		</time>
	);
}

export function formatTotalTokens(
	usage: GenerationUsage | null,
): string | null {
	if (usage === null) return null;
	const total =
		usage.totalTokens ??
		(usage.inputTokens !== undefined && usage.outputTokens !== undefined
			? usage.inputTokens + usage.outputTokens
			: undefined);
	if (total === undefined) return null;
	if (total < 1000) return `${total} tok`;
	return `${(total / 1000).toFixed(1)}k tok`;
}

function UserMessage({
	message,
	editor,
	...controls
}: Controls & { message: Message; editor: ReactNode }) {
	const files = messageFiles(message.content);
	const text = messageText(message.content);
	return (
		<article
			aria-label="User message"
			data-message-id={message.id}
			data-message-role="user"
			className="flex scroll-below-header flex-col items-end gap-1"
		>
			{editor ?? (
				<>
					{files.length > 0 && (
						<ul
							aria-label="Attachments"
							className="flex w-full max-w-xl flex-wrap justify-end gap-2"
						>
							{files.map((part, index) => (
								// Files can repeat, and their order never changes.
								// biome-ignore lint/suspicious/noArrayIndexKey: see above
								<li key={index} className="min-w-0">
									<MessageAttachment part={part} />
								</li>
							))}
						</ul>
					)}
					{text !== "" && (
						<div
							data-message-text=""
							className="max-w-xl rounded-lg bg-muted px-3 py-2 text-sm wrap-anywhere whitespace-pre-wrap"
						>
							{text}
						</div>
					)}
					<div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
						<p className="text-xs text-muted-foreground">
							<MessageTime createdAt={message.createdAt} />
						</p>
						<Toolbar {...controls} />
					</div>
				</>
			)}
		</article>
	);
}

// Reasoning and tool parts are shown through `ActivityGroup` (see
// `displayGroups`).
// The text of a reply that is not being generated is rendered with source
// positions so that selections in it can be asked about, and with marks on
// the parts that asides were opened from.
function Part({
	part,
	settled,
	marks,
	onOpenMark,
	sources,
}: {
	part: ContentPart;
	settled: boolean;
	marks: readonly SourceMark[] | undefined;
	onOpenMark: ((id: string) => void) | undefined;
	sources: SourceMap;
}) {
	switch (part.type) {
		case "text":
			return (
				<div data-message-text="">
					<Markdown
						source={part.text}
						className="text-sm"
						sourcePositions={settled}
						streaming={!settled}
						marks={marks}
						onOpenMark={onOpenMark}
						sources={sources}
					/>
				</div>
			);
		case "file":
			return <MessageAttachment part={part} />;
		case "compaction":
			return <CompactionDivider />;
		// Sources are shown through the citations of the text.
		case "reasoning":
		case "tool-call":
		case "tool-result":
		case "source":
			return null;
	}
}

const LINKED_ERROR_CODES = new Set(["quota_exceeded", "authentication_failed"]);

function ErrorLinks({
	error,
	providerId,
}: {
	error: GenerationError;
	providerId: string | undefined;
}) {
	const providers = useQuery(providersQuery);
	const providerType = providers.data?.find((p) => p.id === providerId)?.type;
	const links = generationErrorLinks(error, providerType);
	if (links.length === 0) return null;
	return (
		<p className="flex flex-wrap gap-3 text-xs">
			{links.map((link) =>
				link.kind === "external" ? (
					<TextLink key={link.label} className="inline-flex items-center gap-1">
						<a href={link.href} target="_blank" rel="noopener noreferrer">
							{link.label}
							<ExternalLink className="size-3" />
						</a>
					</TextLink>
				) : (
					<TextLink key={link.label}>
						<Link to="/settings/providers">{link.label}</Link>
					</TextLink>
				),
			)}
		</p>
	);
}

function ErrorBox({
	error,
	providerId,
}: {
	error: GenerationError | null;
	providerId: string | undefined;
}) {
	const failures = prefetchFailures(error);
	return (
		<div className="flex flex-col gap-2 rounded-md border border-destructive bg-destructive/10 px-3 py-2 text-sm break-words text-destructive">
			<p>{error?.message ?? "The generation failed"}</p>
			{error !== null && LINKED_ERROR_CODES.has(error.code) && (
				<ErrorLinks error={error} providerId={providerId} />
			)}
			{failures !== null && (
				<ul aria-label="Failed URLs" className="flex flex-col gap-1 text-xs">
					{failures.map((failure) => (
						<li key={failure.url}>
							<span className="font-mono">{failure.url}</span> {failure.code}
						</li>
					))}
				</ul>
			)}
			{error?.details !== undefined && failures === null && (
				<details>
					<summary className="cursor-pointer text-xs select-none">
						Provider response
					</summary>
					<pre className="mt-2 overflow-x-auto font-mono text-xs whitespace-pre-wrap text-foreground">
						{prettyJson(error.details)}
					</pre>
				</details>
			)}
		</div>
	);
}

// In the last row, which stays in view while the end of a long reply is not.
function ReplyOutcome({ status }: { status: GenerationStatus }) {
	if (status !== "error" && status !== "aborted") return null;
	const { label, className } = GENERATION_STATUS[status];
	return (
		<>
			<span className={cn("font-medium whitespace-nowrap", className)}>
				{label}
			</span>
			{" · "}
		</>
	);
}

function AssistantMessage({
	message,
	live,
	onShowDetails,
	...controls
}: Controls & {
	message: Message;
	live: LiveGeneration | undefined;
	onShowDetails: (generationId: string) => void;
}) {
	const useLive = runningGeneration(message) !== null && live !== undefined;
	// A reply without a generation was added by hand.
	const status = useLive
		? live.status
		: (message.generation?.status ?? "complete");
	const content = displayedContent(message, live);
	const usage = live?.usage ?? message.generation?.usage ?? null;
	const error = useLive ? live.error : (message.generation?.error ?? null);
	const retrying = useLive ? live.retrying : null;
	const { generation } = message;
	const elidedToolResults =
		(useLive ? live.elidedToolResults : null) ??
		generation?.elidedToolResults ??
		0;
	const tokens = formatTotalTokens(usage);
	const model =
		message.generation?.model ??
		(message.importedModel == null
			? undefined
			: `${message.importedModel} · imported`);
	const asideGroups = controls.asides?.groups;
	const marks = useMemo(
		() =>
			asideGroups === undefined
				? undefined
				: asideMarks(message.content, asideGroups),
		[message.content, asideGroups],
	);
	const sources = useMemo(() => messageSources(content), [content]);

	return (
		<article
			aria-label="Assistant message"
			aria-busy={status === "running"}
			data-message-id={message.id}
			data-message-role="assistant"
			className="flex scroll-below-header flex-col gap-2"
		>
			{/* Parts are only appended while streaming, so indices are stable. */}
			{displayGroups(displayItems(content)).map((group) =>
				group.kind === "activity" ? (
					<ActivityGroup
						key={group.index}
						items={group.items}
						generating={status === "running"}
					/>
				) : (
					<Part
						key={group.index}
						part={group.part}
						settled={status !== "running"}
						marks={marks?.get(group.index)}
						onOpenMark={controls.asides?.onOpen}
						sources={sources}
					/>
				),
			)}
			{status === "running" && (
				<p className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<LoaderCircle className="size-3 shrink-0 animate-spin" />
					{retrying === null
						? "Generating…"
						: `Retrying in ${Math.ceil(retrying.delayMs / 1000)}s (attempt ${retrying.attempt}): ${retrying.reason}`}
				</p>
			)}
			{status === "error" && (
				<ErrorBox error={error} providerId={message.generation?.provider} />
			)}
			{generation !== null && elidedToolResults > 0 && (
				<ElidedToolResults
					count={elidedToolResults}
					onShowDetails={() => onShowDetails(generation.id)}
				/>
			)}
			{/* Kept above the composer while the reply is in view, which fades out
			    into it. The fade is as high as the space above the row, so that it
			    covers nothing at the reply's end. */}
			<div className="sticky-above-composer z-1 mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-background py-1 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-linear-to-t before:from-background before:to-transparent">
				<p className="text-xs wrap-anywhere text-muted-foreground">
					<ReplyOutcome status={status} />
					{[model, tokens]
						.filter((value) => value != null)
						.map((value) => `${value} · `)}
					<MessageTime createdAt={message.createdAt} />
				</p>
				<Toolbar {...controls} />
			</div>
		</article>
	);
}

export function MessageView({
	message,
	live,
	editor,
	onShowDetails,
	...controls
}: Controls & {
	message: Message;
	live?: LiveGeneration;
	onShowDetails: (generationId: string) => void;
	// Replaces a user message while it is being edited.
	editor?: ReactNode;
}) {
	return message.role === "user" ? (
		<UserMessage message={message} editor={editor} {...controls} />
	) : (
		<AssistantMessage
			message={message}
			live={live}
			onShowDetails={onShowDetails}
			{...controls}
		/>
	);
}
