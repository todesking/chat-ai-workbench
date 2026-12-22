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

// What the generation's first LLM call gave the model. Nothing is fetched
// while there is no LLM call.
export function GenerationInput({
	generationId,
	calls,
	running,
}: {
	generationId: string;
	calls: number;
	running: boolean;
}) {
	if (calls === 0) {
		return (
			<Status>
				{running
					? "The first LLM call has not started yet."
					: "The generation ended before calling the LLM."}
			</Status>
		);
	}
	return <CallInput generationId={generationId} call={0} />;
}

function CallInput({
	generationId,
	call,
}: {
	generationId: string;
	call: number;
}) {
	const context = useQuery(generationContextQuery(generationId, call));
	if (context.isPending) return <Status>Loading...</Status>;
	if (context.isError) {
		return (
			<Status>{`Failed to load the input: ${errorMessage(context.error)}`}</Status>
		);
	}
	return <ContextView context={context.data} />;
}

function ContextView({ context }: { context: ModelContext }) {
	const missing = missingPartCount(context);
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
				{context.system.length > 0 && (
					<ContentItem heading="System">
						{context.system.map((section, index) => (
							// Sections never change order.
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							<SystemSectionItem key={index} section={section} />
						))}
					</ContentItem>
				)}
				{context.tools.length > 0 && (
					<ContentItem heading="Tools">
						{context.toolChoice === "none" && (
							<Status>Tool choice: none</Status>
						)}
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
				)}
				{context.messages.map((message, index) => (
					// Messages never change order.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					<MessageItem key={index} message={message} />
				))}
			</ol>
		</div>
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

function MessageItem({ message }: { message: ModelContextMessage }) {
	const role = ROLE_LABELS[message.role];
	const heading = isOutputMessage(message)
		? `${role} (this generation's output)`
		: role;
	const results = sentResults(message.parts);
	return (
		<ContentItem heading={heading}>
			{message.parts.length === 0 ? (
				<PlainText text="" />
			) : (
				contextSegments(message.parts).map((segment) => (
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
