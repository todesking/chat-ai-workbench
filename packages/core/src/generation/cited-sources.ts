import {
	type ContentPart,
	findCitationMarkers,
	type SourcePart,
} from "@caw/shared";

export type SourcesById = ReadonlyMap<string, SourcePart>;

// The sources of the parts, those of tool results before the source parts.
export function sourcesById(parts: readonly ContentPart[]): SourcesById {
	const sources = new Map<string, SourcePart>();
	for (const part of parts) {
		if (part.type === "source") sources.set(part.sourceId, part);
	}
	for (const part of parts) {
		if (part.type !== "tool-result") continue;
		for (const source of part.sources ?? []) {
			sources.set(source.sourceId, { type: "source", ...source });
		}
	}
	return sources;
}

// The sources that `text` cites and `output` has no part of yet, from the tool
// results of `output` and from `input`. Unknown IDs are left out.
export function newlyCitedSources(
	text: string,
	output: readonly ContentPart[],
	input: SourcesById,
): SourcePart[] {
	const recorded = new Set(
		output.flatMap((part) => (part.type === "source" ? [part.sourceId] : [])),
	);
	const cited = new Set(
		findCitationMarkers(text).flatMap(({ sourceIds }) => sourceIds),
	);
	const own = sourcesById(output);
	return [...cited].flatMap((id) =>
		recorded.has(id) ? [] : (own.get(id) ?? input.get(id) ?? []),
	);
}
