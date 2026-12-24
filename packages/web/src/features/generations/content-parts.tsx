import type { ContentPart, TokenEstimate } from "../../api/types.ts";
import { ToolCall } from "../tools/tool-call.tsx";
import { displayItems } from "../tools/tool-parts.ts";
import { ContentItem, PlainText } from "./content-item.tsx";
import type { PartTokens } from "./token-estimates.ts";

function PartBody({
	part,
	nested,
	tokens,
}: {
	part: ContentPart;
	nested: boolean;
	tokens: TokenEstimate | null;
}) {
	switch (part.type) {
		case "text":
			return (
				<ContentItem nested={nested} tokens={tokens}>
					<PlainText text={part.text} />
				</ContentItem>
			);
		case "reasoning":
			return (
				<ContentItem nested={nested} heading="Reasoning" tokens={tokens}>
					<PlainText text={part.text} />
				</ContentItem>
			);
		case "file":
			return (
				<ContentItem nested={nested} heading="File" tokens={tokens}>
					<p className="text-sm break-words">
						{part.filename === undefined
							? part.mediaType
							: `${part.filename} (${part.mediaType})`}
					</p>
				</ContentItem>
			);
		case "source":
			return (
				<ContentItem nested={nested} heading="Source" tokens={tokens}>
					<p className="text-sm break-words">
						<span className="font-mono">{part.sourceId}</span>{" "}
						{[part.title, part.url]
							.filter((value) => value !== undefined)
							.join(" · ")}
					</p>
				</ContentItem>
			);
		case "compaction":
			return (
				<ContentItem nested={nested} heading="Compacted history">
					<p className="text-sm text-muted-foreground">
						A summary of the history before it, encrypted so that only the
						provider can read it.
					</p>
				</ContentItem>
			);
		// Shown through `ToolCall` (see `displayItems`).
		case "tool-call":
		case "tool-result":
			return null;
	}
}

// Parts as plain text; `nested` renders them without list items or boxes, for
// use inside another item. Tool calls are paired with the results among
// `results` (by default `parts`). With `tokens`, each part shows its
// estimated tokens, and a tool call those of the call and its result; with
// `totalAbove`, the only part's are left to the heading above it.
export function ContentParts({
	parts,
	results,
	nested = false,
	tokens,
	totalAbove = false,
}: {
	parts: readonly ContentPart[];
	results?: readonly ContentPart[];
	nested?: boolean;
	tokens?: PartTokens;
	totalAbove?: boolean;
}) {
	// Parts never change order, so indices are stable.
	return displayItems(parts, results).map((item) => {
		if (item.kind !== "tool") {
			return (
				<PartBody
					key={item.index}
					part={item.part}
					nested={nested}
					tokens={totalAbove ? null : (tokens?.parts[item.index] ?? null)}
				/>
			);
		}
		const Wrapper = nested ? "div" : "li";
		return (
			<Wrapper key={item.index}>
				<ToolCall
					call={item.call}
					result={item.result}
					generating={false}
					totalAbove={totalAbove}
					tokens={
						tokens === undefined
							? undefined
							: {
									call: tokens.parts[item.index] ?? null,
									result: tokens.results.get(item.call.toolCallId) ?? null,
								}
					}
				/>
			</Wrapper>
		);
	});
}
