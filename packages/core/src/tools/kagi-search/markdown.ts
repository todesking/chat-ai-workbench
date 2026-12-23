// Escapes plain text (one line) so that Markdown renders it as it is. Only what
// would be read as markup is escaped, as the model reads the escaped text. HTML
// that the text closes and character references are left as they come.

// Micromark ends unquoted values at a `/` after their first character.
const ATTRIBUTES =
	"(?:\\s+[a-z_:][a-z0-9_.:-]*(?:\\s*=\\s*(?:[^\\s\"'=<>`][^\\s\"'=<>`/]*|\"[^\"]*\"|'[^']*'))?)*";
const HTML = [
	"<!--(?:-?>|.*?-->)",
	"<\\?.*?\\?>",
	"<!\\[CDATA\\[.*?\\]\\]>",
	"<![a-z][^>]*>",
	`<[a-z][a-z0-9-]*${ATTRIBUTES}\\s*/?>`,
	"</[a-z][a-z0-9-]*\\s*>",
].join("|");
const URL_IN_BRACKETS = "<https?:[^\\s<>]*>";
// The `<` of what would be a link without its brackets, such as `<std::string>`
// and `<me@example.com>`, and of HTML that the text does not end, which would go
// on in the lines below it, up to whatever ends it there.
const MARKUP_BRACKET = `<(?=${[
	"(?!https?:)[a-z][a-z0-9+.-]+:[^\\s<>]*>",
	"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+>",
].join("|")})|(?!${HTML})<(?=${[
	"\\?|!--|!\\[CDATA\\[|![a-z]",
	`[a-z][a-z0-9-]*${ATTRIBUTES}\\s*(?:/|=\\s*(?:"[^"]*|'[^']*)?)?$`,
	"/[a-z][a-z0-9-]*\\s*$",
].join("|")})`;
const URL_IN_TEXT = "(?<![a-z])(?:https?://|www\\.)(?=[\\p{L}\\p{N}])[^\\s<]+";
const TOKEN = new RegExp(
	[
		`(?<bracket>${MARKUP_BRACKET})`,
		`(?<raw>${HTML}|${URL_IN_BRACKETS})`,
		`${URL_IN_TEXT}(?:(?<beforeBracket>(?=${MARKUP_BRACKET}))|)`,
	].join("|"),
	"giu",
);

// A backslash before punctuation, code spans, `$$` math, the `](` of links, and
// runs of emphasis and strikethrough markers.
const MARKUP = /\\(?=[!-/:-@[-`{-~]|$)|`|\$(?=\$)|\](?=\()|[*~_]+/g;

function escapeMarkup(text: string): string {
	return text.replace(MARKUP, (markup, index: number) => {
		const before = text.charAt(index - 1);
		const after = text.charAt(index + markup.length);
		// Markers between spaces and underscores after a letter open nothing.
		if (/^([*~_])\1*$/.test(markup) && before === " " && after === " ")
			return markup;
		if (/^_+$/.test(markup) && /[a-z0-9]/i.test(before)) return markup;
		return markup.replace(/./g, "\\$&");
	});
}

// A URL becomes a link by itself, with the backslashes in it. One that needs
// them is put in angle brackets instead, without the punctuation after it, or
// (without a scheme) kept from being a link before the backslashes are gone.
// `bounded` is false when a backslash follows it.
function escapeUrl(url: string, bounded: boolean): string {
	const escaped = escapeMarkup(url);
	if (escaped === url && bounded) return url;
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
	for (const { 0: token, index, groups } of text.matchAll(TOKEN)) {
		escaped += escapeMarkup(text.slice(at, index));
		if (groups?.raw !== undefined) escaped += token;
		else if (groups?.bracket !== undefined) escaped += `\\${token}`;
		else escaped += escapeUrl(token, groups?.beforeBracket === undefined);
		at = index + token.length;
	}
	return escaped + escapeMarkup(text.slice(at));
}

const HTML_BLOCK =
	/^<(?!\/?strong\s*>|br\s*\/?>)(?=[!?]|\/?[a-z][a-z0-9-]*(?:[ />]|$))/i;
// What starts a block at a line within a paragraph (a heading, quote, list or
// footnote), or makes the line above a heading or a table.
const BLOCK_START =
	/^(?:#{1,6}(?= |$)|>|[-+](?= )|1(?=[.)] )|\[(?=\^[^\] ]+\]:)|[-=:|](?=[-=:| ]*$))/i;

// For a line below other text of the same paragraph.
export function escapeLine(text: string): string {
	// What follows the escaped `<` is no longer in a tag.
	if (HTML_BLOCK.test(text)) return `\\<${escapeInline(text.slice(1))}`;
	return escapeInline(text).replace(BLOCK_START, (start) =>
		start === "1" ? "1\\" : `\\${start}`,
	);
}
