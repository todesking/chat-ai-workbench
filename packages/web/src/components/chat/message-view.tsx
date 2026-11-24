import { LoaderCircle } from "lucide-react";
import type {
	ContentPart,
	GenerationError,
	GenerationUsage,
	Message,
} from "../../lib/api-types.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { Markdown } from "../markdown/markdown.tsx";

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

function textOf(content: readonly ContentPart[]): string {
	return content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
}

function UserMessage({ message }: { message: Message }) {
	return (
		<article aria-label="User message" className="flex justify-end">
			<div className="max-w-xl rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
				{textOf(message.content)}
			</div>
		</article>
	);
}

function Part({ part }: { part: ContentPart }) {
	switch (part.type) {
		case "text":
			return <Markdown source={part.text} className="text-sm" />;
		case "reasoning":
			return (
				<details className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
					<summary className="cursor-pointer select-none">Reasoning</summary>
					<div className="mt-2 whitespace-pre-wrap">{part.text}</div>
				</details>
			);
		case "file":
			return (
				<p className="text-xs text-muted-foreground">
					Attachment: {part.filename ?? part.mediaType}
				</p>
			);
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
}: {
	message: Message;
	live: LiveGeneration | undefined;
}) {
	const useLive = message.status === "streaming" && live !== undefined;
	const status = useLive ? live.status : message.status;
	const content = useLive ? live.content : message.content;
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
			{content.map((part, index) => (
				// Parts are only appended while streaming.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<Part key={index} part={part} />
			))}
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
			{(model !== undefined || tokens !== null) && (
				<p className="text-xs text-muted-foreground">
					{[model, tokens].filter((value) => value != null).join(" · ")}
				</p>
			)}
		</article>
	);
}

export function MessageView({
	message,
	live,
}: {
	message: Message;
	live?: LiveGeneration;
}) {
	return message.role === "user" ? (
		<UserMessage message={message} />
	) : (
		<AssistantMessage message={message} live={live} />
	);
}
