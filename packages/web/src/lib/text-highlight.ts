import { highlightSegments } from "@caw/core/shared";

// The ranges of the occurrences of the terms in the text below `root`,
// ignoring case and found as the search page marks them (see
// `highlightSegments`). Occurrences spanning text nodes are not found.
export function highlightRanges(
	root: Element,
	terms: readonly string[],
): Range[] {
	const ranges: Range[] = [];
	if (terms.length === 0) return ranges;
	const document = root.ownerDocument;
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const text = node.nodeValue ?? "";
		if (text === "") continue;
		let offset = 0;
		for (const segment of highlightSegments(text, terms)) {
			const end = offset + segment.text.length;
			if (segment.match) {
				const range = document.createRange();
				range.setStart(node, offset);
				range.setEnd(node, end);
				ranges.push(range);
			}
			offset = end;
		}
	}
	return ranges;
}
