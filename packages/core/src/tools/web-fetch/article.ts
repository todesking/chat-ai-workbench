// Referenced explicitly so that packages type-checking these sources see it.
/// <reference path="../../types/turndown-plugin-gfm.d.ts" />
import { gfm } from "@joplin/turndown-plugin-gfm";
import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import TurndownService from "turndown";
import { revealStreamedContent } from "./react-streaming.ts";

// Loaded lazily by web_fetch: jsdom is slow to import.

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
		revealStreamedContent(dom.window.document);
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
