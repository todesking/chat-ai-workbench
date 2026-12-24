import type { ContentPart } from "../../../api/types.ts";
import type { SourceMark } from "../../../components/markdown/source-marks.ts";
import { type AsideGroup, compareAskedAt } from "../conversation-tree.ts";
import { quotePreview } from "../message-text.ts";

const LABEL_QUOTE_LENGTH = 40;

// The accessible name of a mark: "Aside: " and the start of the quote.
export function asideMarkLabel(quote: string): string {
	const characters = [...quotePreview(quote)];
	const start =
		characters.length > LABEL_QUOTE_LENGTH
			? `${characters.slice(0, LABEL_QUOTE_LENGTH).join("")}…`
			: characters.join("");
	return `Aside: ${start}`;
}

// The marks of the asides opened from a reply, by the index of the text part
// they are in: each quote is marked where it first appears in the text parts
// (a quote is a substring of one part as written), opening the group's newest
// leaf. Quotes not found are not marked. Each part's marks are ordered by
// when their quote was last asked about, so that the newest wins where they
// overlap.
export function asideMarks(
	content: readonly ContentPart[],
	groups: readonly AsideGroup[],
): Map<number, SourceMark[]> {
	const marks = new Map<number, SourceMark[]>();
	for (const group of [...groups].sort(compareAskedAt)) {
		if (group.quote === "") continue;
		for (const [index, part] of content.entries()) {
			if (part.type !== "text") continue;
			const start = part.text.indexOf(group.quote);
			if (start === -1) continue;
			const mark = {
				start,
				end: start + group.quote.length,
				id: group.latestLeafId,
				label: asideMarkLabel(group.quote),
			};
			const list = marks.get(index);
			if (list === undefined) marks.set(index, [mark]);
			else list.push(mark);
			break;
		}
	}
	return marks;
}
