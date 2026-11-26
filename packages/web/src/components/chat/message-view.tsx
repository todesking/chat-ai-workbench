import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import type {
	ContentPart,
	GenerationError,
	GenerationUsage,
	Message,
} from "../../lib/api-types.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { messageText } from "../../lib/message-text.ts";
import { displayItems } from "../../lib/tool-parts.ts";
import { Markdown } from "../markdown/markdown.tsx";
import { ToolCall } from "../tools/tool-call.tsx";
import { type MessageAction, MessageMenu } from "./message-menu.tsx";
import { SiblingSwitcher } from "./sibling-switcher.tsx";

export type SiblingNavigation = {
	index: number;
	count: number;
	onSelect: (index: number) => void;
};

type Controls = {
	siblings?: SiblingNavigation;
	actions?: readonly MessageAction[];
};

// The content as currently shown: the live state while streaming.
export function displayedContent(
	message: Message,
	live: LiveGeneration | undefined,
): Message["content"] {
	return message.status === "streaming" && live !== undefined
		? live.content
		: message.content;
}

function Toolbar({ siblings, actions }: Controls) {
	return (
		<div className="flex items-center gap-1">
			{siblings !== undefined && <SiblingSwitcher {...siblings} />}
			{actions !== undefined && <MessageMenu actions={actions} />}
		</div>
	);
}

export function formatTokens(usage: GenerationUsage | null): string | null {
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

export function formatErrorDetails(details: unknown): string {
	if (typeof details === "string") {
		try {
			return JSON.stringify(JSON.parse(details), null, 2);
		} catch {
			return details;
		}
	}
	return JSON.stringify(details, null, 2);
}

function UserMessage({
	message,
	editor,
	...controls
}: Controls & { message: Message; editor: ReactNode }) {
	return (
		<article
			aria-label="User message"
			className="flex flex-col items-end gap-1"
		>
			{editor ?? (
				<>
					<div className="max-w-xl rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
						{messageText(message.content)}
					</div>
					<Toolbar {...controls} />
				</>
			)}
		</article>
	);
}

// Tool parts are shown through `ToolCall` (see `displayItems`).
function Part({ part }: { part: ContentPart }) {
	switch (part.type) {
		case "text":
			return <Markdown source={part.text} className="text-sm" />;
		case "reasoning":
			return (
				<details className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
					<summary className="cursor-pointer select-none">Reasoning</summary>
					<Markdown source={part.text} className="mt-2" />
				</details>
			);
		case "file":
			return (
				<p className="text-xs text-muted-foreground">
					Attachment: {part.filename ?? part.mediaType}
				</p>
			);
		case "tool-call":
		case "tool-result":
			return null;
	}
}

function ErrorBox({ error }: { error: GenerationError | null }) {
	return (
		<div className="flex flex-col gap-2 rounded-md border border-destructive bg-destructive/10 px-3 py-2 text-sm text-destructive">
			<p>{error?.message ?? "The generation failed"}</p>
			{error?.details !== undefined && (
				<details>
					<summary className="cursor-pointer text-xs select-none">
						Provider response
					</summary>
					<pre className="mt-2 overflow-x-auto font-mono text-xs whitespace-pre-wrap text-foreground">
						{formatErrorDetails(error.details)}
					</pre>
				</details>
			)}
		</div>
	);
}

function AssistantMessage({
	message,
	live,
	...controls
}: Controls & {
	message: Message;
	live: LiveGeneration | undefined;
}) {
	const useLive = message.status === "streaming" && live !== undefined;
	const status = useLive ? live.status : message.status;
	const content = displayedContent(message, live);
	const usage = live?.usage ?? message.generation?.usage ?? null;
	const error = useLive ? live.error : (message.generation?.error ?? null);
	const retrying = useLive ? live.retrying : null;
	const tokens = formatTokens(usage);
	const model = message.generation?.model;

	return (
		<article
			aria-label="Assistant message"
			aria-busy={status === "streaming"}
			className="flex flex-col gap-2"
		>
			{/* Parts are only appended while streaming, so indices are stable. */}
			{displayItems(content).map((item) =>
				item.kind === "tool" ? (
					<ToolCall
						key={item.index}
						call={item.call}
						result={item.result}
						generating={status === "streaming"}
					/>
				) : (
					<Part key={item.index} part={item.part} />
				),
			)}
			{status === "streaming" && (
				<p className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<LoaderCircle className="size-3 animate-spin" />
					{retrying === null
						? "Generating..."
						: `Retrying in ${Math.ceil(retrying.delayMs / 1000)}s (attempt ${retrying.attempt}): ${retrying.reason}`}
				</p>
			)}
			{status === "aborted" && (
				<p className="text-xs font-medium text-warning">Aborted</p>
			)}
			{status === "error" && <ErrorBox error={error} />}
			<div className="flex items-center justify-between gap-2">
				<p className="text-xs text-muted-foreground">
					{[model, tokens].filter((value) => value != null).join(" · ")}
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
	...controls
}: Controls & {
	message: Message;
	live?: LiveGeneration;
	// Replaces a user message while it is being edited.
	editor?: ReactNode;
}) {
	return message.role === "user" ? (
		<UserMessage message={message} editor={editor} {...controls} />
	) : (
		<AssistantMessage message={message} live={live} {...controls} />
	);
}
