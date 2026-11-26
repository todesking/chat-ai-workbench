// HTML fixtures for the web_fetch tests.

const encoder = new TextEncoder();

export function concatBytes(
	parts: (string | Uint8Array)[],
): Uint8Array<ArrayBuffer> {
	const chunks = parts.map((part) =>
		typeof part === "string" ? encoder.encode(part) : part,
	);
	const result = new Uint8Array(
		chunks.reduce((total, chunk) => total + chunk.byteLength, 0),
	);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}

function hex(value: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(Buffer.from(value, "hex"));
}

// "日本語の記事" and "本文です。" in legacy Japanese encodings.
export const JAPANESE = {
	title: "日本語の記事",
	sentence: "本文です。",
	shift_jis: {
		title: hex("93fa967b8cea82cc8b4c8e96"),
		sentence: hex("967b95b682c582b78142"),
	},
	"euc-jp": {
		title: hex("c6fccbdcb8eca4ceb5adbbf6"),
		sentence: hex("cbdccab8a4c7a4b9a1a3"),
	},
};

const PARAGRAPH =
	"This paragraph is part of the main article body. It is long enough for Readability to treat the surrounding element as the article content, with commas, sentences, and more words.";

export function articleHtml(
	options: { head?: string; title?: string; extra?: string } = {},
): string {
	const title = options.title ?? "Example Article";
	return `<!DOCTYPE html>
<html>
<head>
${options.head ?? '<meta charset="utf-8">'}
<title>${title}</title>
<meta property="og:site_name" content="Example Site">
<meta property="article:published_time" content="2026-01-01T00:00:00Z">
</head>
<body>
<nav><a href="/">Home</a> <a href="/about">About</a> <a href="/contact">Contact</a></nav>
<article>
<h1>${title}</h1>
<p class="byline">By Jane Writer</p>
<p>${PARAGRAPH} See <a href="../related/page.html">the related page</a>.</p>
<p>${PARAGRAPH}</p>
<p>${PARAGRAPH}</p>
<table>
<thead><tr><th>Name</th><th>Value</th></tr></thead>
<tbody><tr><td>alpha</td><td>1</td></tr><tr><td>beta</td><td>2</td></tr></tbody>
</table>
${options.extra ?? ""}
<p>${PARAGRAPH}</p>
</article>
<footer>Copyright footer text</footer>
</body>
</html>`;
}

// An article page whose title and a paragraph are in a legacy encoding.
export function legacyArticleBytes(
	encoding: "shift_jis" | "euc-jp",
	head: string,
): Uint8Array<ArrayBuffer> {
	const bytes = JAPANESE[encoding];
	const html = articleHtml({
		head,
		title: "@@TITLE@@",
		extra: "<p>@@SENTENCE@@</p>",
	});
	return concatBytes(
		html.split(/(@@TITLE@@|@@SENTENCE@@)/).map((segment) => {
			if (segment === "@@TITLE@@") return bytes.title;
			if (segment === "@@SENTENCE@@") return bytes.sentence;
			return segment;
		}),
	);
}
