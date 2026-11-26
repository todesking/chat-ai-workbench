import { gfm } from "@joplin/turndown-plugin-gfm";
import { Readability } from "@mozilla/readability";
import sniffHTMLEncoding from "html-encoding-sniffer";
import { JSDOM, VirtualConsole } from "jsdom";
import TurndownService from "turndown";

export type ContentType = {
	// Lowercased, without parameters.
	mediaType: string;
	charset?: string;
};

export function parseContentType(
	header: string | null,
): ContentType | undefined {
	if (header === null) return undefined;
	const [type = "", ...params] = header.split(";");
	const mediaType = type.trim().toLowerCase();
	if (mediaType === "") return undefined;
	let charset: string | undefined;
	for (const param of params) {
		const index = param.indexOf("=");
		if (index === -1) continue;
		if (param.slice(0, index).trim().toLowerCase() !== "charset") continue;
		const value = param
			.slice(index + 1)
			.trim()
			.replace(/^"(.*)"$/, "$1");
		if (value !== "") charset = value;
		break;
	}
	return charset === undefined ? { mediaType } : { mediaType, charset };
}

export const HTML_MEDIA_TYPES = ["text/html", "application/xhtml+xml"];
export const TEXT_MEDIA_TYPES = ["text/plain", "text/markdown"];

function decode(bytes: Uint8Array, encoding: string): string {
	try {
		return new TextDecoder(encoding).decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}

function bomEncoding(bytes: Uint8Array): string | undefined {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return "utf-8";
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
	return undefined;
}

// Uses the BOM, then the Content-Type charset, then (for HTML) the
// `<meta charset>` / `http-equiv` declaration, and falls back to UTF-8.
export function decodeBody(
	bytes: Uint8Array,
	contentType: ContentType,
): string {
	if (HTML_MEDIA_TYPES.includes(contentType.mediaType)) {
		const encoding = sniffHTMLEncoding(bytes, {
			transportLayerEncodingLabel: contentType.charset,
			defaultEncoding: "UTF-8",
		});
		return decode(bytes, encoding);
	}
	return decode(bytes, bomEncoding(bytes) ?? contentType.charset ?? "utf-8");
}

export type ExtractedArticle = {
	title: string | null;
	byline?: string;
	publishedTime?: string;
	siteName?: string;
	markdown: string;
};

function createTurndown(): TurndownService {
	const turndown = new TurndownService({
		headingStyle: "atx",
		codeBlockStyle: "fenced",
		bulletListMarker: "-",
	});
	turndown.use(gfm);
	return turndown;
}

function nonEmpty(value: string | null | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

// Extracts the article of an HTML page as Markdown, with relative links
// resolved against `url`. Undefined when Readability finds no article.
export function extractArticle(
	html: string,
	url: string,
): ExtractedArticle | undefined {
	const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
	try {
		const article = new Readability(dom.window.document).parse();
		if (article === null || nonEmpty(article.content) === undefined) {
			return undefined;
		}
		const markdown = createTurndown()
			.turndown(article.content ?? "")
			.trim();
		const result: ExtractedArticle = {
			title: nonEmpty(article.title) ?? null,
			markdown,
		};
		const byline = nonEmpty(article.byline);
		if (byline !== undefined) result.byline = byline;
		const publishedTime = nonEmpty(article.publishedTime);
		if (publishedTime !== undefined) result.publishedTime = publishedTime;
		const siteName = nonEmpty(article.siteName);
		if (siteName !== undefined) result.siteName = siteName;
		return result;
	} finally {
		dom.window.close();
	}
}
