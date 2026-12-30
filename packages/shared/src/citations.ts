// Citation markers in message text, in OpenAI's format:
// START family DELIMITER field [DELIMITER field ...] STOP, where the fields of
// the `cite` family are source ids (the `sourceId` of the message's `source`
// parts) optionally followed by a line range locator (`L8-L13`).

export const CITATION_START = "\ue200";
export const CITATION_STOP = "\ue201";
export const CITATION_DELIMITER = "\ue202";

export const CITE_FAMILY = "cite";

export type CitationMarker = {
	// The marker's range in the text, in UTF-16 code units, STOP included.
	start: number;
	end: number;
	family: string;
	// The fields after the family, as written.
	fields: string[];
	// For `cite` markers only; empty and null for other families.
	sourceIds: string[];
	locator: string | null;
};

const FAMILY = /^[A-Za-z0-9_-]+$/;
const SOURCE_ID = /^[A-Za-z0-9_-]+$/;
const LOCATOR = /^L\d+(?:-L\d+)?$/;

type MarkerFields = Omit<CitationMarker, "start" | "end">;

// The marker made of `body` (the text between START and STOP), or null when
// it does not follow the grammar.
export function parseCitationMarker(body: string): MarkerFields | null {
	if (/[\ue200\ue201\r\n]/.test(body)) return null;
	const [family = "", ...fields] = body.split(CITATION_DELIMITER);
	if (!FAMILY.test(family) || fields.length === 0) return null;
	if (family !== CITE_FAMILY) {
		return { family, fields, sourceIds: [], locator: null };
	}
	const last = fields.at(-1) ?? "";
	const hasLocator = fields.length > 1 && LOCATOR.test(last);
	const sourceIds = hasLocator ? fields.slice(0, -1) : fields;
	if (!sourceIds.every((id) => SOURCE_ID.test(id))) return null;
	return { family, fields, sourceIds, locator: hasLocator ? last : null };
}

// The `cite` marker of one or more sources, which `findCitationMarkers` reads
// back as the same ids. Throws for what it would not: no ids, an invalid id, or
// a last one that looks like a locator.
export function citeMarker(sourceIds: readonly string[]): string {
	const body = [CITE_FAMILY, ...sourceIds].join(CITATION_DELIMITER);
	if (parseCitationMarker(body)?.sourceIds.length !== sourceIds.length) {
		throw new Error(`Cannot be cited: ${JSON.stringify(sourceIds)}`);
	}
	return `${CITATION_START}${body}${CITATION_STOP}`;
}

// The markers of a text in order. Sequences that do not follow the grammar
// (unclosed, empty family, line breaks inside, ...) are not markers.
export function findCitationMarkers(text: string): CitationMarker[] {
	const markers: CitationMarker[] = [];
	let from = 0;
	while (true) {
		const start = text.indexOf(CITATION_START, from);
		if (start === -1) break;
		const stop = text.indexOf(CITATION_STOP, start + 1);
		if (stop === -1) break;
		const parsed = parseCitationMarker(text.slice(start + 1, stop));
		if (parsed === null) {
			from = start + 1;
			continue;
		}
		markers.push({ start, end: stop + 1, ...parsed });
		from = stop + 1;
	}
	return markers;
}

// The text with each marker replaced by what `replace` returns for it.
export function replaceCitationMarkers(
	text: string,
	replace: (marker: CitationMarker) => string,
): string {
	let result = "";
	let position = 0;
	for (const marker of findCitationMarkers(text)) {
		result += text.slice(position, marker.start) + replace(marker);
		position = marker.end;
	}
	return result + text.slice(position);
}

export function stripCitationMarkers(text: string): string {
	return replaceCitationMarkers(text, () => "");
}

// Where a marker that has not been closed yet starts at the end of a text
// being written (a START with neither a STOP nor a line break after it), or
// null when there is none.
export function openCitationMarkerStart(text: string): number | null {
	const start = text.lastIndexOf(CITATION_START);
	if (start === -1) return null;
	return /[\ue201\r\n]/.test(text.slice(start + 1)) ? null : start;
}
