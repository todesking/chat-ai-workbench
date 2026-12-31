import { citeMarker } from "@caw/shared";

// How the tools show the model the marker to cite a source with, and what they
// record of the source.

export function markerLine(sourceId: string): string {
	return `Citation Marker: ${citeMarker([sourceId])}`;
}

export function withMarkerLine(sourceId: string, text: string): string {
	return `${markerLine(sourceId)}\n\n${text}`;
}

// Undefined unless the text starts with an ISO 8601 date: `Date.parse` finds
// one in nearly any text with a number.
export function parsePublishedAt(
	text: string | null | undefined,
): number | undefined {
	const trimmed = text?.trim() ?? "";
	if (!/^\d{4}-\d{2}-\d{2}(?!\d)/.test(trimmed)) return undefined;
	const time = Date.parse(trimmed);
	return Number.isNaN(time) ? undefined : time;
}
