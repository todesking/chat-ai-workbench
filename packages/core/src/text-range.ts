// Cutting long texts into pieces by code points, at line breaks where
// possible. Shared by web_fetch's `offset` and the project documents' chunks
// and reads, which follow the same rule: a piece holds at most `maxChars`
// code points, and when the rest does not fit it ends after the last line
// break in it if that keeps at least half of `maxChars`.

export type TextRange = {
	text: string;
	// Where the rest starts, in code points; null when the text ends here.
	nextOffset: number | null;
};

// The piece of `text` that starts at the code point `offset`.
export function textRange(
	text: string,
	offset: number,
	maxChars: number,
): TextRange {
	const limit = offset + maxChars;
	let index = 0;
	let position = 0;
	let start = text.length;
	let lineEnd: { index: number; position: number } | undefined;
	for (const char of text) {
		if (index === offset) start = position;
		if (index === limit) {
			const cut =
				lineEnd !== undefined && lineEnd.index - offset >= maxChars / 2
					? lineEnd
					: { index, position };
			return { text: text.slice(start, cut.position), nextOffset: cut.index };
		}
		index++;
		position += char.length;
		if (char === "\n") lineEnd = { index, position };
	}
	return { text: text.slice(start), nextOffset: null };
}

export type TextPiece = {
	// Where the piece starts, in code points.
	offset: number;
	text: string;
};

// Splits the whole text into the pieces that successive textRange calls
// would give, in one pass. An empty text has no pieces.
export function splitText(text: string, maxChars: number): TextPiece[] {
	const pieces: TextPiece[] = [];
	let start = { index: 0, position: 0 };
	let lineEnd: { index: number; position: number } | undefined;
	let index = 0;
	let position = 0;
	for (const char of text) {
		if (index - start.index === maxChars) {
			const cut =
				lineEnd !== undefined && lineEnd.index - start.index >= maxChars / 2
					? lineEnd
					: { index, position };
			pieces.push({
				offset: start.index,
				text: text.slice(start.position, cut.position),
			});
			start = cut;
			// The last line break was at the cut or before it.
			lineEnd = undefined;
		}
		index++;
		position += char.length;
		if (char === "\n") lineEnd = { index, position };
	}
	if (position > start.position) {
		pieces.push({ offset: start.index, text: text.slice(start.position) });
	}
	return pieces;
}

export function countCodePoints(text: string): number {
	let count = 0;
	for (const _ of text) count++;
	return count;
}
