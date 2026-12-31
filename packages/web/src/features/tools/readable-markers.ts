import { CITE_FAMILY, replaceCitationMarkers } from "@caw/shared";

// The text with the IDs of the sources in place of each `cite` marker, whose
// characters have no glyphs. For showing only: the result cites nothing.
export function withReadableMarkers(text: string): string {
	return replaceCitationMarkers(
		text,
		({ start, end, family, sourceIds, locator }) => {
			if (family !== CITE_FAMILY) return text.slice(start, end);
			const ids = sourceIds.join(", ");
			return locator === null ? ids : `${ids} (${locator})`;
		},
	);
}
