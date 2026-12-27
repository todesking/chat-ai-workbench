// A textarea gives its value with LF only, so compare a stored text with it
// through this.
export function normalizeLineBreaks(text: string): string {
	return text.replace(/\r\n?/g, "\n");
}
