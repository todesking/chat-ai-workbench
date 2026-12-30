import { CITE_FAMILY, citeMarker, findCitationMarkers } from "@caw/shared";

// How the model is asked to write its markers: as `cite` markers, or as
// `【turn0search0】`.
export type MarkerForm = "marker" | "bracket";

export function writeMarker(form: MarkerForm, sourceId: string): string {
	return form === "marker" ? citeMarker([sourceId]) : `【${sourceId}】`;
}

export type CitationCounts = {
	// Markers whose sources all exist.
	valid: number;
	// Markers with a source that does not exist.
	unknown: number;
	// What was meant as a marker but does not follow the form.
	malformed: number;
	// Source ids outside of all the above.
	bare: number;
	// The valid and unknown markers that are in code or bold.
	inCodeOrBold: number;
};

export type CitationScore = CitationCounts & {
	// The text with its markers as `⟦turn0search0⟧`, and what is left of the
	// marker characters by their code points.
	visibleText: string;
};

type Range = { start: number; end: number };
type Marker = Range & { sourceIds: string[]; label: string };

const ID = "turn\\d+[a-z]+\\d+";
const BRACKET_MARKER = new RegExp(`【(${ID})】`, "g");
const BARE_ID = new RegExp(`(?<![a-z0-9])${ID}(?![a-z0-9])`, "gi");

// The marker characters spelled out: `\ue200`, `&#xe200;` or `U+E200`.
const SPELLED_CHARACTER = /(?:\\u\{?|&#x|<?U\+)(e20[0-2])[};>]?/gi;

// Up to the next marker character on the line, or else what an id is made of.
const FIELD = "(?:[^\\ue200-\\ue202\\n]{0,40}(?=[\\ue201\\ue202])|[\\w-]*)";
const BROKEN_CITE_MARKER = new RegExp(
	[
		// With at least one of the marker characters.
		`(?:\\ue200${FIELD}|[\\w-]*(?=[\\ue201\\ue202]))(?:\\ue202${FIELD})*\\ue201?`,
		// With all of them lost, or replaced by something else.
		`cite[^a-z0-9\\n]{0,2}${ID}`,
	].join("|"),
	"gi",
);

const BROKEN_BRACKET_MARKER = new RegExp(
	[
		// Closed, with something that is not (only) one id. Other text may be in
		// such brackets too, mostly in Japanese.
		"【(?=[^【】\\n]*(?:turn\\s*\\d|†)|\\s*\\d+\\s*】)[^【】\\n]*】",
		// In other brackets.
		`[[［〔][^[\\]［］〔〕\\n]*${ID}[^[\\]［］〔〕\\n]*[\\]］〕]`,
		// With one of the brackets missing.
		`[【[［〔]\\s*${ID}\\s*[】\\]］〕]?`,
		`${ID}\\s*[】\\]］〕]`,
	].join("|"),
	"gi",
);

function findMarkers(text: string, form: MarkerForm): Marker[] {
	if (form === "bracket") {
		return [...text.matchAll(BRACKET_MARKER)].map((match) => {
			const [marker, id = ""] = match;
			const start = match.index;
			return {
				start,
				end: start + marker.length,
				sourceIds: [id],
				label: id,
			};
		});
	}
	return findCitationMarkers(text)
		.filter((marker) => marker.family === CITE_FAMILY)
		.map(({ start, end, sourceIds, fields }) => ({
			start,
			end,
			sourceIds,
			label: fields.join(", "),
		}));
}

function replaceRanges<T extends Range>(
	text: string,
	ranges: readonly T[],
	replace: (range: T) => string,
): string {
	let result = "";
	let position = 0;
	for (const range of ranges) {
		result += text.slice(position, range.start) + replace(range);
		position = range.end;
	}
	return result + text.slice(position);
}

function matchRanges(text: string, pattern: RegExp): Range[] {
	return [...text.matchAll(pattern)].map((match) => ({
		start: match.index,
		end: match.index + match[0].length,
	}));
}

function fencedCode(text: string): Range[] {
	const ranges: Range[] = [];
	let open: { start: number; fence: string } | undefined;
	for (const match of text.matchAll(/.*(?:\n|$)/g)) {
		const line = match[0].trim();
		if (open === undefined) {
			const fence = /^(?:`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[0];
			if (fence !== undefined) open = { start: match.index, fence };
		} else if (
			line.startsWith(open.fence) &&
			line === open.fence.charAt(0).repeat(line.length)
		) {
			ranges.push({ start: open.start, end: match.index + match[0].length });
			open = undefined;
		}
	}
	if (open !== undefined) ranges.push({ start: open.start, end: text.length });
	return ranges;
}

const CODE_SPAN = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;
const BOLD = /(\*\*|__)(?=\S).+?(?<=\S)\1/g;

// Told from the text alone, which is close enough to what Markdown makes of it.
function codeAndBold(text: string): Range[] {
	// Of the same length, so that the ranges fit the text.
	const mask = ({ start, end }: Range) => "x".repeat(end - start);
	const fenced = fencedCode(text);
	const withoutFenced = replaceRanges(text, fenced, mask);
	const spans = matchRanges(withoutFenced, CODE_SPAN);
	const withoutCode = replaceRanges(withoutFenced, spans, mask);
	return [...fenced, ...spans, ...matchRanges(withoutCode, BOLD)];
}

// Counts the matches and takes them out of the text.
function takeOut(
	text: string,
	pattern: RegExp,
): { count: number; rest: string } {
	let count = 0;
	const rest = text.replace(pattern, () => {
		count++;
		return "\n";
	});
	return { count, rest };
}

function codePoint(character: string): string {
	return `<U+${character.charCodeAt(0).toString(16).toUpperCase()}>`;
}

// Counts the citations of a reply to a conversation with the given sources.
export function scoreCitations(
	text: string,
	form: MarkerForm,
	sourceIds: readonly string[],
): CitationScore {
	const markers = findMarkers(text, form);
	const valid = markers.filter((marker) =>
		marker.sourceIds.every((id) => sourceIds.includes(id)),
	).length;
	const marked = codeAndBold(text);

	const outside = replaceRanges(text, markers, () => "\n").replace(
		SPELLED_CHARACTER,
		(_, code: string) => String.fromCharCode(Number.parseInt(code, 16)),
	);
	const brokenCite = takeOut(outside, BROKEN_CITE_MARKER);
	const brokenBracket =
		form === "bracket"
			? takeOut(brokenCite.rest, BROKEN_BRACKET_MARKER)
			: { count: 0, rest: brokenCite.rest };

	return {
		valid,
		unknown: markers.length - valid,
		malformed: brokenCite.count + brokenBracket.count,
		bare: takeOut(brokenBracket.rest, BARE_ID).count,
		inCodeOrBold: markers.filter((marker) =>
			marked.some(
				(range) => range.start < marker.end && marker.start < range.end,
			),
		).length,
		visibleText: replaceRanges(
			text,
			markers,
			(marker) => `⟦${marker.label}⟧`,
		).replace(/[\ue200-\ue202]/g, codePoint),
	};
}
