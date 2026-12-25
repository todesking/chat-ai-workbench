import type { JsonObject } from "@caw/shared";
import { WebFetchFailure } from "./errors.ts";
import { decodeBody } from "./extract.ts";
import type { PageResponse } from "./page.ts";
import { isJsonMediaType, isXmlMediaType } from "./page-type.ts";

export type ExtractedBody = { text: string; mediaType: string };

export async function extractBody(
	page: PageResponse,
	output: JsonObject,
	signal: AbortSignal,
): Promise<ExtractedBody> {
	const { finalUrl, status, type, raw } = page;
	if (type.kind === "pdf") {
		const { extractPdf } = await import("../../pdf.ts");
		const pdf = await extractPdf(page.bytes, signal);
		if ("error" in pdf) {
			throw new WebFetchFailure("extraction_failed", pdf.error, {
				status,
				raw,
				url: finalUrl,
			});
		}
		output.title = pdf.title;
		if (pdf.byline !== undefined) output.byline = pdf.byline;
		if (pdf.publishedTime !== undefined) {
			output.publishedTime = pdf.publishedTime;
		}
		output.pageCount = pdf.pageCount;
		return { text: pdf.text, mediaType: "text/plain; charset=utf-8" };
	}

	const markdownType = "text/markdown; charset=utf-8";
	const text = decodeBody(page.bytes, type.contentType);
	if (type.kind === "text") {
		const { mediaType } = type.contentType;
		if (isJsonMediaType(mediaType)) {
			return { text, mediaType: "application/json; charset=utf-8" };
		}
		if (isXmlMediaType(mediaType)) {
			return { text, mediaType: "application/xml; charset=utf-8" };
		}
		return {
			text,
			mediaType:
				mediaType === "text/plain" ? "text/plain; charset=utf-8" : markdownType,
		};
	}
	const { extractArticle } = await import("./article.ts");
	const article = extractArticle(text, finalUrl);
	if (article === undefined) {
		throw new WebFetchFailure(
			"extraction_failed",
			"No article content could be extracted from the page",
			{ status, raw, url: finalUrl },
		);
	}
	output.title = article.title;
	if (article.byline !== undefined) output.byline = article.byline;
	if (article.publishedTime !== undefined) {
		output.publishedTime = article.publishedTime;
	}
	if (article.siteName !== undefined) output.siteName = article.siteName;
	return { text: article.markdown, mediaType: markdownType };
}
