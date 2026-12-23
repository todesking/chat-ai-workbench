// Escapes plain text (one line) so that Markdown renders it as it is. Only what
// would be read as markup is escaped, as the model reads the escaped text. HTML
// tags and character references are left as they come.

const URL_IN_TEXT = /(?<![a-z])(?:https?:\/\/|www\.)(?=[\p{L}\p{N}])[^\s<]+/giu;

// A backslash before punctuation, code spans, `$$` math, the `](` of links, and
// runs of emphasis and strikethrough markers.
const MARKUP = /\\(?=[!-/:-@[-`{-~]|$)|`|\$(?=\$)|\](?=\()|[*~_]+/g;

function escapeMarkup(text: string): string {
	return text.replace(MARKUP, (markup, index: number) => {
		const before = text.charAt(index - 1);
		const after = text.charAt(index + markup.length);
		// Markers between spaces and underscores after a letter open nothing.
		if (/^[*~_]/.test(markup) && before === " " && after === " ") return markup;
		if (/^_+$/.test(markup) && /[a-z0-9]/i.test(before)) return markup;
		return markup.replace(/./g, "\\$&");
	});
}

// A URL becomes a link by itself, with the backslashes in it. One that needs
// them is put in angle brackets instead, without the punctuation after it, or
// (without a scheme) kept from being a link before the backslashes are gone.
function escapeUrl(url: string): string {
	const escaped = escapeMarkup(url);
	if (escaped === url) return url;
	if (/^www/i.test(url)) return escaped.replace(".", "\\.");
	const address = url.replace(
		url.includes("(")
			? /[!"',.:;?*_~\]]*(?:>.*)?$/
			: /[!"'),.:;?*_~\]]*(?:>.*)?$/,
		"",
	);
	return `<${address}>${escapeMarkup(url.slice(address.length))}`;
}

export function escapeInline(text: string): string {
	let escaped = "";
	let at = 0;
	for (const { 0: url, index } of text.matchAll(URL_IN_TEXT)) {
		escaped += escapeMarkup(text.slice(at, index)) + escapeUrl(url);
		at = index + url.length;
	}
	return escaped + escapeMarkup(text.slice(at));
}

// What starts a block at a line within a paragraph (a heading, quote, list,
// HTML block or footnote), or makes the line above a heading or a table.
const BLOCK_START =
	/^(?:#{1,6}(?= |$)|>|[-+](?= )|1(?=[.)] )|<(?!\/?strong\s*>|br\s*\/?>)(?=[!?]|\/?[a-z][a-z0-9-]*(?:[ />]|$))|\[(?=\^[^\] ]+\]:)|[-=:|](?=[-=:| ]*$))/i;

// For a line below other text of the same paragraph.
export function escapeLine(text: string): string {
	return escapeInline(text).replace(BLOCK_START, (start) =>
		start === "1" ? "1\\" : `\\${start}`,
	);
}
