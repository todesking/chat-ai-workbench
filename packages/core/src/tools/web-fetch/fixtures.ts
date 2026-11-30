// HTML and PDF fixtures for the web_fetch tests.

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

// A minimal PDF built from code, with byte offsets computed for the xref
// table. `latin` pages use the standard Helvetica font; `japanese` pages use
// a non-embedded Type0 font whose text needs the Adobe-Japan1 CMaps.
export type PdfFixture = {
	font?: "latin" | "japanese";
	pages: string[][];
	info?: Record<string, string>;
};

function pdfString(value: string): string {
	if (/^[\x20-\x7e]*$/.test(value)) {
		return `(${value.replace(/[\\()]/g, "\\$&")})`;
	}
	return `<FEFF${utf16beHex(value)}>`;
}

function utf16beHex(value: string): string {
	let result = "";
	for (let i = 0; i < value.length; i++) {
		result += value.charCodeAt(i).toString(16).padStart(4, "0");
	}
	return result.toUpperCase();
}

function contentStream(font: "latin" | "japanese", lines: string[]): string {
	if (lines.length === 0) return "";
	const shown = lines.map((line, i) => {
		const text = font === "latin" ? pdfString(line) : `<${utf16beHex(line)}>`;
		return `${i === 0 ? "" : "0 -16 Td "}${text} Tj`;
	});
	return `BT /F1 12 Tf 72 720 Td ${shown.join(" ")} ET`;
}

export function pdfBytes(fixture: PdfFixture): Uint8Array<ArrayBuffer> {
	const font = fixture.font ?? "latin";
	const objects: string[] = [];
	const add = (body: string) => {
		objects.push(body);
		return objects.length;
	};
	const reserve = () => add("");

	const catalog = reserve();
	const pages = reserve();
	let fontRef: number;
	if (font === "latin") {
		fontRef = add(
			"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
		);
	} else {
		const descriptor = add(
			"<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
		);
		const cidFont = add(
			`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 5 >> /FontDescriptor ${descriptor} 0 R /DW 1000 >>`,
		);
		fontRef = add(
			`<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UTF16-H /DescendantFonts [${cidFont} 0 R] >>`,
		);
	}
	const kids = fixture.pages.map((lines) => {
		const content = contentStream(font, lines);
		const stream = add(
			`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		);
		return add(
			`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontRef} 0 R >> >> /Contents ${stream} 0 R >>`,
		);
	});
	objects[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
	objects[pages - 1] =
		`<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] /Count ${kids.length} >>`;
	const info =
		fixture.info === undefined
			? undefined
			: add(
					`<< ${Object.entries(fixture.info)
						.map(([key, value]) => `/${key} ${pdfString(value)}`)
						.join(" ")} >>`,
				);

	const parts: (string | Uint8Array)[] = [
		"%PDF-1.7\n%",
		new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]),
		"\n",
	];
	let offset = 15;
	const offsets = objects.map((body, i) => {
		const start = offset;
		const text = `${i + 1} 0 obj\n${body}\nendobj\n`;
		parts.push(text);
		offset += encoder.encode(text).byteLength;
		return start;
	});
	const xref = [
		"xref\n",
		`0 ${objects.length + 1}\n`,
		"0000000000 65535 f \n",
		...offsets.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`),
	].join("");
	const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${info === undefined ? "" : ` /Info ${info} 0 R`} >>\nstartxref\n${offset}\n%%EOF\n`;
	parts.push(xref, trailer);
	return concatBytes(parts);
}
