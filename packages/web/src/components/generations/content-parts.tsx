import type { ContentPart } from "../../lib/api-types.ts";
import { displayItems } from "../../lib/tool-parts.ts";
import { ToolCall } from "../tools/tool-call.tsx";
import { ContentItem, PlainText } from "./content-item.tsx";

function PartBody({ part, nested }: { part: ContentPart; nested: boolean }) {
	switch (part.type) {
		case "text":
			return (
				<ContentItem nested={nested}>
					<PlainText text={part.text} />
				</ContentItem>
			);
		case "reasoning":
			return (
				<ContentItem nested={nested} heading="Reasoning">
					<PlainText text={part.text} />
				</ContentItem>
			);
		case "file":
			return (
				<ContentItem nested={nested} heading="File">
					<p className="text-sm break-words">
						{part.filename === undefined
							? part.mediaType
							: `${part.filename} (${part.mediaType})`}
					</p>
				</ContentItem>
			);
		case "source":
			return (
				<ContentItem nested={nested} heading="Source">
					<p className="text-sm break-words">
						<span className="font-mono">{part.sourceId}</span>{" "}
						{[part.title, part.url]
							.filter((value) => value !== undefined)
							.join(" · ")}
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
// `results` (by default `parts`).
export function ContentParts({
	parts,
	results,
	nested = false,
}: {
	parts: readonly ContentPart[];
	results?: readonly ContentPart[];
	nested?: boolean;
}) {
	// Parts never change order, so indices are stable.
	return displayItems(parts, results).map((item) => {
		if (item.kind !== "tool") {
			return <PartBody key={item.index} part={item.part} nested={nested} />;
		}
		const Wrapper = nested ? "div" : "li";
		return (
			<Wrapper key={item.index}>
				<ToolCall call={item.call} result={item.result} generating={false} />
			</Wrapper>
		);
	});
}
