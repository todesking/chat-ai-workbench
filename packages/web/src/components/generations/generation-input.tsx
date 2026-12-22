import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import type {
	ContentPart,
	ModelContext,
	ModelContextMessage,
} from "../../lib/api-types.ts";
import {
	type ContextOverlap,
	contextOverlap,
	sameAsStepLabel,
} from "../../lib/generation-steps.ts";
import {
	type ContextSegment,
	contextSegments,
	isOutputMessage,
	missingPartCount,
	partTypesLabel,
	SYSTEM_SOURCE_LABELS,
	sentResults,
} from "../../lib/model-context.ts";
import { generationContextQuery } from "../../lib/queries.ts";
import { Button } from "../ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible.tsx";
import { ContentItem, PlainText } from "./content-item.tsx";
import { ContentParts } from "./content-parts.tsx";
import { CollapsibleJson, Status } from "./json-view.tsx";

const ROLE_LABELS: Record<ModelContextMessage["role"], string> = {
	user: "User",
	assistant: "Assistant",
};

// What an LLM call gave the model. From the second call on, `previous` is
// the step of the call before it, whose context is fetched too so that what
// the two share is folded under "Same as step N".
export function CallInput({
	generationId,
	call,
	previous,
}: {
	generationId: string;
	call: number;
	previous: { call: number; stepNumber: number } | null;
}) {
	const context = useQuery(generationContextQuery(generationId, call));
	const previousContext = useQuery({
		...generationContextQuery(generationId, previous?.call ?? call),
		enabled: previous !== null,
	});
	if (context.isPending || (previous !== null && previousContext.isPending)) {
		return <Status>Loading...</Status>;
	}
	if (context.isError) {
		return (
			<Status>{`Failed to load the input: ${errorMessage(context.error)}`}</Status>
		);
	}
	// Shown unfolded when the previous context cannot be loaded.
	const fold =
		previous !== null && previousContext.data !== undefined
			? {
					stepNumber: previous.stepNumber,
					overlap: contextOverlap(previousContext.data, context.data),
				}
			: null;
	return <ContextView context={context.data} fold={fold} />;
}

type Fold = { stepNumber: number; overlap: ContextOverlap };

function ContextView({
	context,
	fold,
}: {
	context: ModelContext;
	fold: Fold | null;
}) {
	const missing = missingPartCount(context);
	const system = context.system.length > 0 && (
		<ContentItem heading="System">
			{context.system.map((section, index) => (
				// Sections never change order.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<SystemSectionItem key={index} section={section} />
			))}
		</ContentItem>
	);
	const tools = context.tools.length > 0 && (
		<ContentItem heading="Tools">
			{context.toolChoice === "none" && <Status>Tool choice: none</Status>}
			<ul className="flex flex-col gap-2">
				{context.tools.map((tool) => (
					<li key={tool.name} className="flex flex-col gap-1">
						<span className="font-mono text-sm">{tool.name}</span>
						<PlainText text={tool.description} />
						<CollapsibleJson
							label={`Input schema of ${tool.name}`}
							value={tool.inputSchema}
						/>
					</li>
				))}
			</ul>
		</ContentItem>
	);
	return (
		<div className="flex flex-col gap-3">
			{missing > 0 && (
				<Status>
					{missing === 1
						? "1 input part no longer exists."
						: `${missing} input parts no longer exist.`}
				</Status>
			)}
			<ol aria-label="Input" className="flex flex-col gap-2">
				{system !== false &&
					(fold?.overlap.sameSystem ? (
						<Folded label={`System: same as step ${fold.stepNumber}`}>
							{system}
						</Folded>
					) : (
						system
					))}
				{tools !== false &&
					(fold?.overlap.sameTools ? (
						<Folded label={`Tools: same as step ${fold.stepNumber}`}>
							{tools}
						</Folded>
					) : (
						tools
					))}
				<Messages messages={context.messages} fold={fold} />
			</ol>
		</div>
	);
}

// The messages, those shared with the previous call's context folded into
// one item: the messages equal from the start and the first parts of the next.
function Messages({
	messages,
	fold,
}: {
	messages: ModelContextMessage[];
	fold: Fold | null;
}) {
	const sameMessages = fold?.overlap.sameMessages ?? 0;
	const sameParts = fold?.overlap.sameParts ?? 0;
	const split = sameParts > 0 ? messages[sameMessages] : undefined;
	const rest = messages.slice(sameMessages + (split === undefined ? 0 : 1));
	return (
		<>
			{fold !== null && (sameMessages > 0 || split !== undefined) && (
				<Folded label={sameAsStepLabel(fold.stepNumber, fold.overlap)}>
					{messages.slice(0, sameMessages).map((message, index) => (
						// Messages never change order.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						<MessageItem key={index} message={message} />
					))}
					{split !== undefined && (
						<MessageItem message={split} end={sameParts} />
					)}
				</Folded>
			)}
			{split !== undefined && <MessageItem message={split} start={sameParts} />}
			{rest.map((message, index) => (
				// Messages never change order.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<MessageItem key={index} message={message} />
			))}
		</>
	);
}

// Items hidden under one line until expanded.
function Folded({ label, children }: { label: string; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	return (
		<li className="rounded-md border border-dashed border-border p-2">
			<Collapsible open={open} onOpenChange={setOpen}>
				<CollapsibleTrigger asChild>
					<Button type="button" variant="ghost" size="xs">
						<ChevronRight className={open ? "rotate-90" : undefined} />
						{label}
					</Button>
				</CollapsibleTrigger>
				<CollapsibleContent className="pt-2">
					<ol aria-label={label} className="flex flex-col gap-2">
						{children}
					</ol>
				</CollapsibleContent>
			</Collapsible>
		</li>
	);
}

function SystemSectionItem({
	section,
}: {
	section: ModelContext["system"][number];
}) {
	return (
		<ContentItem nested heading={SYSTEM_SOURCE_LABELS[section.source]}>
			<PlainText text={section.text} />
		</ContentItem>
	);
}

// A message, or its parts from `start` to `end` when it is split by a fold
// (marked "continued" after it). Tool calls find their results among all of
// the message's parts.
function MessageItem({
	message,
	start = 0,
	end,
}: {
	message: ModelContextMessage;
	start?: number;
	end?: number;
}) {
	const role = ROLE_LABELS[message.role];
	const name = isOutputMessage(message)
		? `${role} (this generation's output)`
		: role;
	const heading = start > 0 ? `${name} (continued)` : name;
	const parts = message.parts.slice(start, end);
	const results = sentResults(message.parts);
	return (
		<ContentItem heading={heading}>
			{parts.length === 0 ? (
				<PlainText text="" />
			) : (
				contextSegments(parts).map((segment) => (
					<Segment key={segment.index} segment={segment} results={results} />
				))
			)}
		</ContentItem>
	);
}

function Frame({ label, children }: { label: string; children: ReactNode }) {
	return (
		<section
			aria-label={label}
			className="flex flex-col gap-1 rounded-md border border-dashed border-border p-2"
		>
			<p className="text-xs font-medium text-muted-foreground">{label}</p>
			{children}
		</section>
	);
}

function Segment({
	segment,
	results,
}: {
	segment: ContextSegment;
	results: ContentPart[];
}) {
	switch (segment.kind) {
		case "sent":
			return <ContentParts parts={segment.parts} results={results} nested />;
		case "inline":
			return (
				<Frame label="Added by the app">
					<ContentParts parts={segment.parts} results={results} nested />
				</Frame>
			);
		case "omitted":
			return <OmittedParts parts={segment.parts} results={results} />;
		case "elided":
			return (
				<Frame label="Elided">
					<p className="text-xs text-muted-foreground">Sent instead:</p>
					<PlainText text={segment.placeholder} />
					<CollapsibleJson label="Original part" value={segment.part} />
				</Frame>
			);
		case "missing":
			return (
				<p className="text-sm text-muted-foreground">
					{segment.count === 1
						? "(part not found)"
						: `(${segment.count} parts not found)`}
				</p>
			);
	}
}

function OmittedParts({
	parts,
	results,
}: {
	parts: ContentPart[];
	results: ContentPart[];
}) {
	const [open, setOpen] = useState(false);
	const label = `Not sent: ${partTypesLabel(parts)}`;
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			className="rounded-md border border-dashed border-border p-2"
		>
			<CollapsibleTrigger asChild>
				<Button type="button" variant="ghost" size="xs">
					<ChevronRight className={open ? "rotate-90" : undefined} />
					{label}
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-1 pt-2 text-muted-foreground">
				<ContentParts parts={parts} results={results} nested />
			</CollapsibleContent>
		</Collapsible>
	);
}
