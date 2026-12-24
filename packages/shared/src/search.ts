import * as z from "zod";
import { ConversationSummarySchema } from "./conversation.ts";
import { TimestampSchema } from "./schema-helpers.ts";

// A piece of a searched text, marked when it is an occurrence of a term.
export type SearchSegment = { text: string; match: boolean };

// Where a hit message is in its conversation's tree: on the path from the
// active leaf to the root, in an aside (its root or below it), or on another
// branch.
export type SearchHitBranch = "active" | "other" | "aside";

export type ConversationSearchHit = {
	messageId: string;
	role: "user" | "assistant";
	createdAt: number;
	segments: SearchSegment[];
	branch: SearchHitBranch;
	// The reply quoted by the outermost aside containing the hit, when branch
	// is "aside".
	asideSource: { id: string; onActiveBranch: boolean } | null;
};

export const SEARCH_QUERY_MAX_LENGTH = 500;
export const SEARCH_QUERY_MAX_TERMS = 16;

const SEPARATORS = new Set([" ", "\t", "\n", "\r", "　"]);

// Splits a query into its terms: words separated by whitespace (including
// U+3000), and phrases in double quotes, which run to the closing quote or
// the end of the line. Empty terms are dropped; limits are not checked.
export function splitSearchQuery(query: string): string[] {
	const terms: string[] = [];
	let i = 0;
	while (i < query.length) {
		const c = query.charAt(i);
		if (SEPARATORS.has(c)) {
			i++;
			continue;
		}
		let end: number;
		if (c === '"') {
			end = i + 1;
			while (end < query.length && !'"\n\r'.includes(query.charAt(end))) end++;
			terms.push(query.slice(i + 1, end));
			i = end + 1;
		} else {
			end = i;
			while (
				end < query.length &&
				!SEPARATORS.has(query.charAt(end)) &&
				query.charAt(end) !== '"'
			) {
				end++;
			}
			terms.push(query.slice(i, end));
			i = end;
		}
	}
	return terms.filter((term) => [...term].some((ch) => !SEPARATORS.has(ch)));
}

export type HighlightOptions = {
	// Cuts the text around the first occurrence to about this many characters
	// (newlines folded into spaces), with an ellipsis where it was cut.
	maxLength?: number;
	// Characters kept before the first occurrence when cutting (at most half
	// of maxLength).
	context?: number;
};

const ELLIPSIS = "…";

// Splits the text into segments at the occurrences of the terms, ignoring
// case. Overlapping occurrences are merged into one marked segment.
export function highlightSegments(
	text: string,
	terms: readonly string[],
	options: HighlightOptions = {},
): SearchSegment[] {
	const source =
		options.maxLength === undefined ? text : text.replace(/\s*[\r\n]\s*/g, " ");
	const ranges = matchRanges(source, terms);
	let start = 0;
	let end = source.length;
	if (options.maxLength !== undefined && source.length > options.maxLength) {
		const first = ranges[0]?.[0] ?? 0;
		const context = Math.min(
			options.context ?? 40,
			Math.floor(options.maxLength / 2),
		);
		start = Math.max(0, first - context);
		end = Math.min(source.length, start + options.maxLength);
		start = Math.max(0, end - options.maxLength);
		start = codePointBoundary(source, start);
		end = codePointBoundary(source, end);
	}
	const segments: SearchSegment[] = [];
	const push = (part: string, match: boolean) => {
		if (part === "") return;
		const last = segments.at(-1);
		if (last !== undefined && last.match === match) last.text += part;
		else segments.push({ text: part, match });
	};
	if (start > 0) push(ELLIPSIS, false);
	let position = start;
	for (const [from, to] of ranges) {
		const a = Math.max(from, start);
		const b = Math.min(to, end);
		if (a >= b) continue;
		push(source.slice(position, a), false);
		push(source.slice(a, b), true);
		position = b;
	}
	push(source.slice(position, end), false);
	if (end < source.length) push(ELLIPSIS, false);
	return segments;
}

// The sorted and merged [start, end) ranges of every occurrence of the terms.
function matchRanges(
	text: string,
	terms: readonly string[],
): [number, number][] {
	const found: [number, number][] = [];
	for (const term of terms) {
		if (term === "") continue;
		const pattern = new RegExp(escapeRegExp(term), "giu");
		for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
			found.push([m.index, m.index + m[0].length]);
			// Step past the first character only, so occurrences may overlap.
			pattern.lastIndex =
				m.index + ((text.codePointAt(m.index) ?? 0) > 0xffff ? 2 : 1);
		}
	}
	found.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
	const merged: [number, number][] = [];
	for (const range of found) {
		const last = merged.at(-1);
		if (last !== undefined && range[0] <= last[1]) {
			last[1] = Math.max(last[1], range[1]);
		} else {
			merged.push([range[0], range[1]]);
		}
	}
	return merged;
}

function escapeRegExp(text: string): string {
	return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

// Moves an index off the middle of a surrogate pair.
function codePointBoundary(text: string, index: number): number {
	const code = text.charCodeAt(index);
	return index > 0 && code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}

export const SearchSegmentSchema = z
	.object({
		text: z.string(),
		match: z.boolean().meta({
			description: "Whether the text is an occurrence of a search term",
		}),
	})
	.meta({ id: "SearchSegment" });

export const SearchHitSchema = z
	.object({
		messageId: z.string(),
		role: z.enum(["user", "assistant"]),
		createdAt: TimestampSchema,
		segments: z.array(SearchSegmentSchema),
		branch: z.enum(["active", "other", "aside"]).meta({
			description:
				"`active`: on the path from the active leaf to the root; `aside`: an aside's root or below it; `other`: any other branch",
		}),
		asideSource: z
			.object({ id: z.string(), onActiveBranch: z.boolean() })
			.nullable()
			.meta({
				description:
					"For `aside` hits, the reply quoted by the outermost aside containing the hit; otherwise null",
			}),
	})
	.meta({ id: "SearchHit" });

export const SearchItemSchema = z
	.object({
		conversation: ConversationSummarySchema,
		title: z.array(SearchSegmentSchema).nullable().meta({
			description: "The title's segments when a term occurs in it, else null",
		}),
		hitCount: z.number().int().meta({
			description: "The number of messages in which a term occurs",
		}),
		hits: z.array(SearchHitSchema).meta({
			description: "The oldest three of those messages",
		}),
	})
	.meta({ id: "SearchItem" });

export const SearchPageSchema = z
	.object({
		items: z.array(SearchItemSchema),
		nextCursor: z.string().nullable(),
	})
	.meta({ id: "SearchPage" });
