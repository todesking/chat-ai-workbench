import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { errorMessage } from "../../api/client.ts";
import { generationContextQuery } from "../../api/queries.ts";
import type {
	ContentPart,
	LlmCallTokens,
	ModelContext,
	ModelContextMessage,
	TokenEstimate,
} from "../../api/types.ts";
import { Disclosure } from "../../components/common/disclosure.tsx";
import {
	CollapsibleJson,
	JsonView,
} from "../../components/common/json-view.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { Placeholder } from "../../components/common/page.tsx";
import { TokenCount, WithTokens } from "../tools/token-count.tsx";
import { sumTokens } from "../tools/token-estimate.ts";
import { ContentItem, PlainText } from "./content-item.tsx";
import { ContentParts } from "./content-parts.tsx";
import {
	type ContextOverlap,
	contextOverlap,
	sameAsStepLabel,
} from "./generation-steps.ts";
import {
	type ContextSegment,
	contextSegments,
	missingPartCount,
	partTypesLabel,
	SYSTEM_SOURCE_LABELS,
	sentResults,
} from "./model-context.ts";
import {
	foldedMessageTokens,
	isSoleMessageItem,
	messagePartTokens,
	type PartTokens,
	slicePartTokens,
} from "./token-estimates.ts";

type InputTokens = LlmCallTokens["input"];

const ROLE_LABELS: Record<ModelContextMessage["role"], string> = {
	user: "User",
	assistant: "Assistant",
};

// What an LLM call gave the model. From the second call on, `previous` is
// the step of the call before it, whose context is fetched too so that what
// the two share is folded under "Same as step N". With `tokens`, the
// elements show their estimated tokens.
export function CallInput({
	generationId,
	call,
	previous,
	tokens,
}: {
	generationId: string;
	call: number;
	previous: { call: number; stepNumber: number } | null;
	tokens?: InputTokens;
}) {
	const context = useQuery(generationContextQuery(generationId, call));
	const previousContext = useQuery({
		...generationContextQuery(generationId, previous?.call ?? call),
		enabled: previous !== null,
	});
	// A query without data is pending again while it is refetched: once the
	// previous context has failed to load, the input stays shown.
	const awaitingPrevious =
		previous !== null &&
		previousContext.isPending &&
		!previousContext.isFetchedAfterMount;
	if (context.isPending || awaitingPrevious) {
		return <Placeholder>Loading...</Placeholder>;
	}
	if (context.data === undefined) {
		return (
			<Placeholder>{`Failed to load the input: ${errorMessage(context.error)}`}</Placeholder>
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
	return (
		<>
			<LoadError message="Failed to load the input" error={context.error} />
			<ContextView context={context.data} fold={fold} tokens={tokens} />
		</>
	);
}

type Fold = { stepNumber: number; overlap: ContextOverlap };

function ContextView({
	context,
	fold,
	tokens,
}: {
	context: ModelContext;
	fold: Fold | null;
	tokens: InputTokens | undefined;
}) {
	const missing = missingPartCount(context);
	const systemTokens = tokens === undefined ? null : sumTokens(tokens.system);
	// The size of a tool the provider runs is not known.
	const toolTokens = context.tools.map((tool, index) =>
		tool.hosted === undefined ? tokens?.tools[index] : null,
	);
	const toolsTokens = sumTokens(toolTokens);
	const system = context.system.length > 0 && (
		<ContentItem heading="System" tokens={systemTokens}>
			{context.system.map((section, index) => (
				<SystemSectionItem
					// Sections never change order.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={index}
					section={section}
					tokens={
						context.system.length === 1 ? undefined : tokens?.system[index]
					}
				/>
			))}
		</ContentItem>
	);
	const tools = context.tools.length > 0 && (
		<ContentItem heading="Tools" tokens={toolsTokens}>
			{context.toolChoice === "none" && (
				<Placeholder>Tool choice: none</Placeholder>
			)}
			<ul className="flex flex-col gap-2">
				{context.tools.map((tool, index) => (
					<li key={tool.name} className="flex flex-col gap-1">
						<div className="flex flex-wrap items-baseline gap-x-2">
							<span className="font-mono text-sm">{tool.name}</span>
							{context.tools.length > 1 && (
								<TokenCount estimate={toolTokens[index]} />
							)}
						</div>
						<PlainText text={tool.description} />
						{tool.hosted === undefined ? (
							<CollapsibleJson
								label={`Input schema of ${tool.name}`}
								value={tool.inputSchema}
							/>
						) : (
							<HostedToolOptions
								name={tool.name}
								options={tool.hosted.options}
							/>
						)}
					</li>
				))}
			</ul>
		</ContentItem>
	);
	return (
		<div className="flex flex-col gap-3">
			{missing > 0 && (
				<Placeholder>
					{missing === 1
						? "1 input part no longer exists."
						: `${missing} input parts no longer exist.`}
				</Placeholder>
			)}
			<ol aria-label="Input" className="flex flex-col gap-2">
				{system !== false &&
					(fold?.overlap.sameSystem ? (
						<Folded
							label={`System: same as step ${fold.stepNumber}`}
							tokens={systemTokens}
						>
							{system}
						</Folded>
					) : (
						system
					))}
				{tools !== false &&
					(fold?.overlap.sameTools ? (
						<Folded
							label={`Tools: same as step ${fold.stepNumber}`}
							tokens={toolsTokens}
						>
							{tools}
						</Folded>
					) : (
						tools
					))}
				<Messages
					messages={context.messages}
					fold={fold}
					tokens={tokens?.messages}
				/>
			</ol>
		</div>
	);
}

// A tool the provider runs is sent as its name and options only.
function HostedToolOptions({
	name,
	options,
}: {
	name: string;
	options: Record<string, unknown>;
}) {
	if (Object.keys(options).length === 0) {
		return (
			<Placeholder>
				Run by the provider, without options. The description is not sent.
			</Placeholder>
		);
	}
	return (
		<>
			<Placeholder>
				Run by the provider with these options. The description is not sent.
			</Placeholder>
			<JsonView label={`Options of ${name}`} value={options} />
		</>
	);
}

// The messages, those shared with the previous call's context folded into
// one item: the messages equal from the start and the first parts of the next.
function Messages({
	messages,
	fold,
	tokens,
}: {
	messages: ModelContextMessage[];
	fold: Fold | null;
	tokens: InputTokens["messages"] | undefined;
}) {
	const sameMessages = fold?.overlap.sameMessages ?? 0;
	const sameParts = fold?.overlap.sameParts ?? 0;
	const split = sameParts > 0 ? messages[sameMessages] : undefined;
	const restStart = sameMessages + (split === undefined ? 0 : 1);
	const partTokens = (message: ModelContextMessage, index: number) =>
		tokens === undefined
			? undefined
			: messagePartTokens(message, tokens[index]?.parts);
	return (
		<>
			{fold !== null && (sameMessages > 0 || split !== undefined) && (
				<Folded
					label={sameAsStepLabel(fold.stepNumber, fold.overlap)}
					tokens={
						tokens === undefined
							? null
							: foldedMessageTokens(tokens, sameMessages, sameParts)
					}
				>
					{messages.slice(0, sameMessages).map((message, index) => (
						<MessageItem
							// Messages never change order.
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							key={index}
							message={message}
							tokens={partTokens(message, index)}
						/>
					))}
					{split !== undefined && (
						<MessageItem
							message={split}
							end={sameParts}
							tokens={partTokens(split, sameMessages)}
						/>
					)}
				</Folded>
			)}
			{split !== undefined && (
				<MessageItem
					message={split}
					start={sameParts}
					tokens={partTokens(split, sameMessages)}
				/>
			)}
			{messages.slice(restStart).map((message, index) => (
				<MessageItem
					// Messages never change order.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={index}
					message={message}
					tokens={partTokens(message, restStart + index)}
				/>
			))}
		</>
	);
}

// Items hidden under one line until expanded, with the tokens they add up to.
function Folded({
	label,
	tokens,
	children,
}: {
	label: string;
	tokens: TokenEstimate | null;
	children: ReactNode;
}) {
	return (
		<li className="rounded-md border border-dashed border-border p-2">
			<Disclosure
				label={label}
				header={(trigger) => (
					<WithTokens estimate={tokens}>{trigger}</WithTokens>
				)}
			>
				<ol aria-label={label} className="flex flex-col gap-2">
					{children}
				</ol>
			</Disclosure>
		</li>
	);
}

function SystemSectionItem({
	section,
	tokens,
}: {
	section: ModelContext["system"][number];
	tokens: TokenEstimate | undefined;
}) {
	return (
		<ContentItem
			nested
			heading={SYSTEM_SOURCE_LABELS[section.source]}
			tokens={tokens}
		>
			<PlainText text={section.text} />
		</ContentItem>
	);
}

// A message, or its parts from `start` to `end` when it is split by a fold
// (marked "continued" after it). Tool calls find their results among all of
// the message's parts. `tokens` are the estimates of all of its parts; the
// heading gives the total of those shown, which an only part does not repeat.
function MessageItem({
	message,
	start = 0,
	end,
	tokens,
}: {
	message: ModelContextMessage;
	start?: number;
	end?: number;
	tokens: PartTokens | undefined;
}) {
	const role = ROLE_LABELS[message.role];
	const heading = start > 0 ? `${role} (continued)` : role;
	const parts = message.parts.slice(start, end);
	const results = sentResults(message.parts);
	const shown =
		tokens === undefined ? undefined : slicePartTokens(tokens, start, end);
	const totalAbove = isSoleMessageItem(parts);
	return (
		<ContentItem
			heading={heading}
			tokens={shown === undefined ? null : sumTokens(shown.parts)}
		>
			{parts.length === 0 ? (
				<PlainText text="" />
			) : (
				contextSegments(parts).map((segment) => (
					<Segment
						key={segment.index}
						segment={segment}
						results={results}
						tokens={shown}
						totalAbove={totalAbove}
					/>
				))
			)}
		</ContentItem>
	);
}

function Frame({
	label,
	tokens,
	children,
}: {
	label: string;
	tokens?: TokenEstimate | null;
	children: ReactNode;
}) {
	return (
		<section
			aria-label={label}
			className="flex flex-col gap-1 rounded-md border border-dashed border-border p-2"
		>
			<WithTokens estimate={tokens}>
				<p className="text-xs font-medium text-muted-foreground">{label}</p>
			</WithTokens>
			{children}
		</section>
	);
}

// `tokens`: the estimates of the parts of the message item the segment is
// in, by their position there.
function Segment({
	segment,
	results,
	tokens,
	totalAbove,
}: {
	segment: ContextSegment;
	results: ContentPart[];
	tokens: PartTokens | undefined;
	totalAbove: boolean;
}) {
	const segmentTokens = (count: number) =>
		tokens === undefined
			? undefined
			: slicePartTokens(tokens, segment.index, segment.index + count);
	switch (segment.kind) {
		case "sent":
			return (
				<ContentParts
					parts={segment.parts}
					results={results}
					nested
					tokens={segmentTokens(segment.parts.length)}
					totalAbove={totalAbove}
				/>
			);
		case "inline":
			return (
				<Frame label="Added by the app">
					<ContentParts
						parts={segment.parts}
						results={results}
						nested
						tokens={segmentTokens(segment.parts.length)}
						totalAbove={totalAbove}
					/>
				</Frame>
			);
		case "omitted":
			return (
				<UnsentParts label="Not sent" parts={segment.parts} results={results} />
			);
		case "compacted":
			return (
				<UnsentParts
					label="Not sent (compacted)"
					parts={segment.parts}
					results={results}
				/>
			);
		case "elided":
			return (
				<Frame
					label="Elided"
					tokens={totalAbove ? null : tokens?.parts[segment.index]}
				>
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

function UnsentParts({
	label,
	parts,
	results,
}: {
	label: string;
	parts: ContentPart[];
	results: ContentPart[];
}) {
	return (
		<Disclosure
			label={`${label}: ${partTypesLabel(parts)}`}
			className="rounded-md border border-dashed border-border p-2"
			contentClassName="flex flex-col gap-1 text-muted-foreground"
		>
			<ContentParts parts={parts} results={results} nested />
		</Disclosure>
	);
}
