import type { TextRange } from "../text-range.ts";

// What the tools tell the model about a part of a longer text, read with an
// `offset` in characters.

// Undefined when `offset` is within the text; 0 always is.
export function invalidOffsetMessage(
	offset: number,
	totalChars: number,
): string | undefined {
	if (offset === 0 || offset < totalChars) return undefined;
	return `Offset ${offset} is not before the end of the text, which has ${totalChars} characters`;
}

// The text of a range with notes on what is missing before and after it.
// `idParameter` is the parameter of the tool that names the text.
export function withPartNotes(
	{ text, nextOffset }: TextRange,
	offset: number,
	totalChars: number,
	toolName: string,
	idParameter: string,
): string {
	const parts = [text];
	if (offset > 0) {
		parts.unshift(`[Continued from character ${offset} of ${totalChars}.]`);
	}
	if (nextOffset !== null) {
		parts.push(
			`[Truncated at character ${nextOffset} of ${totalChars}. To read the rest, call ${toolName} again with the same ${idParameter} and offset: ${nextOffset}.]`,
		);
	}
	return parts.join("\n\n");
}
