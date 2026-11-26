import type { ContentPart, GenerationSnapshot } from "../../lib/api-types.ts";
import { ContentItem, PlainText } from "./content-item.tsx";
import { Status } from "./json-view.tsx";

function OutputPart({ part }: { part: ContentPart }) {
	switch (part.type) {
		case "text":
			return (
				<ContentItem>
					<PlainText text={part.text} />
				</ContentItem>
			);
		case "reasoning":
			return (
				<ContentItem heading="Reasoning">
					<PlainText text={part.text} />
				</ContentItem>
			);
		case "file":
			return (
				<ContentItem heading="File">
					<p className="text-sm break-words">
						{part.filename === undefined
							? part.mediaType
							: `${part.filename} (${part.mediaType})`}
					</p>
				</ContentItem>
			);
		case "tool-call":
			return (
				<ContentItem heading="Tool call">
					<p className="text-sm break-words">{part.toolName}</p>
				</ContentItem>
			);
		case "tool-result":
			return (
				<ContentItem heading={part.isError ? "Tool error" : "Tool result"}>
					<p className="text-sm break-words">{part.toolName}</p>
				</ContentItem>
			);
	}
}

// The output parts recorded when the generation finished, as plain text.
export function GenerationOutput({
	generation,
}: {
	generation: Pick<GenerationSnapshot, "status" | "output">;
}) {
	if (generation.status === "running") {
		return (
			<Status>
				The generation is running. The output is shown here once it finishes.
			</Status>
		);
	}
	const { output } = generation;
	if (output === null) {
		return (
			<Status>
				No output was recorded for this generation. See the response chunks in
				Raw data for what the provider returned.
			</Status>
		);
	}
	if (output.length === 0) return <Status>The output is empty.</Status>;
	return (
		<ol aria-label="Output" className="flex flex-col gap-2">
			{output.map((part, index) => (
				// Parts never change order.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<OutputPart key={index} part={part} />
			))}
		</ol>
	);
}
