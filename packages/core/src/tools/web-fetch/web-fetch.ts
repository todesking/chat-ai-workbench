import type { JsonObject, ToolResultBlob } from "@caw/shared";
import * as z from "zod";
import { countCodePoints, textRange } from "../../text-range.ts";
import { KagiApiKeyError } from "../kagi.ts";
import { networkErrorMessage } from "../network-error.ts";
import { invalidOffsetMessage, withPartNotes } from "../partial-text.ts";
import { saveTextBlob } from "../text-blob.ts";
import { TimeoutError, withTimeout } from "../timeout.ts";
import { type AppTool, defineTool, type ToolResult } from "../types.ts";
import type { WebFetchCall } from "./call.ts";
import { failureResult, toFailure, WebFetchFailure } from "./errors.ts";
import { decodeBody } from "./extract.ts";
import {
	type CachedKagiExtract,
	cachedKagiExtract,
	cacheKagiExtract,
	failureDetail,
	fetchKagiExtract,
	KagiExtractFailure,
	type KagiExtractPage,
} from "./kagi-extract.ts";
import {
	DEFAULT_WEB_FETCH_LIMITS,
	WEB_FETCH_TOOL_NAME,
	type WebFetchLimits,
} from "./limits.ts";
import {
	cachedPage,
	cacheKey,
	isHttpUrl,
	loadPage,
	type PageResponse,
} from "./page.ts";
import { isJsonMediaType, isXmlMediaType } from "./page-type.ts";

export const WEB_FETCH_DEFAULT_MAX_CHARS = 100_000;
export const WEB_FETCH_DEFAULT_CACHE_MAX_AGE = 86_400;

const inputSchema = z.strictObject({
	url: z
		.string()
		.refine(isHttpUrl, "Must be an absolute http or https URL")
		.describe("The absolute http or https URL of the page to fetch."),
	offset: z
		.number()
		.int()
		.nonnegative()
		.default(0)
		.describe(
			"Where to start reading the page text, in characters. To read the rest of a truncated result, pass the nextOffset it gave.",
		),
});

const optionsSchema = z.strictObject({
	maxChars: z
		.number()
		.int()
		.positive()
		.default(WEB_FETCH_DEFAULT_MAX_CHARS)
		.meta({
			description:
				"Upper limit of the page text sent to the model, in characters (code points)",
		}),
	cacheMaxAge: z
		.number()
		.int()
		.nonnegative()
		.default(WEB_FETCH_DEFAULT_CACHE_MAX_AGE)
		.meta({
			description:
				"How long a fetched page is reused for the same URL, in seconds; 0 neither reads nor writes the cache",
		}),
	kagiExtractFallback: z.boolean().default(false).meta({
		description:
			"When fetching a page directly fails (HTTP 401, 403, 429, 451 or 5xx, or no content could be extracted), send its https URL to the Kagi Extract API and fetch it again through Kagi. Needs tools.web_fetch.apiKey; Kagi charges for each page",
	}),
});

type ExtractedBody = { text: string; mediaType: string };

async function extractBody(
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

type TextSource = {
	// The HTTP status of a directly fetched page.
	status?: number;
	raw: ToolResultBlob;
	fetchedAt: string;
	cached: boolean;
};

// Cuts the text at the call's `offset` and `maxChars`, with notes on where it continues,
// and completes `output`. `failureOutput` goes into an invalid offset error.
async function textResult(
	{ offset, maxChars, ctx }: WebFetchCall,
	output: JsonObject,
	body: ExtractedBody,
	source: TextSource,
	failureOutput: JsonObject = {},
): Promise<ToolResult> {
	const { text, mediaType } = body;
	const { raw, status } = source;
	const totalChars = countCodePoints(text);
	const offsetError = invalidOffsetMessage(offset, totalChars);
	if (offsetError !== undefined) {
		throw new WebFetchFailure("invalid_offset", offsetError, {
			status,
			raw,
			output: { totalChars, ...failureOutput },
		});
	}
	const range = textRange(text, offset, maxChars);
	const { nextOffset } = range;
	const bodyText = withPartNotes(
		range,
		offset,
		totalChars,
		WEB_FETCH_TOOL_NAME,
		"url",
	);
	const blob = await saveTextBlob(ctx, bodyText, mediaType);
	Object.assign(output, {
		fetchedAt: source.fetchedAt,
		totalChars,
		offset,
		nextOffset,
		truncated: nextOffset !== null,
		cached: source.cached,
	});
	return { output, body: blob, raw };
}

async function pageResult(
	call: WebFetchCall,
	page: PageResponse,
	signal: AbortSignal,
): Promise<ToolResult> {
	const { finalUrl, status } = page;
	const output: JsonObject = {
		url: call.url,
		finalUrl,
		status,
		title: null,
		source: "direct",
	};
	const body = await extractBody(page, output, signal);
	return textResult(call, output, body, page);
}

async function kagiExtractResult(
	call: WebFetchCall,
	page: KagiExtractPage,
	fallbackFrom: JsonObject,
): Promise<ToolResult> {
	const output: JsonObject = {
		url: call.url,
		finalUrl: page.url,
		status: null,
		title: null,
		source: "kagi_extract",
		fallbackFrom,
	};
	try {
		return await textResult(
			call,
			output,
			{ text: page.markdown, mediaType: "text/markdown; charset=utf-8" },
			page,
			{ source: "kagi_extract", fallbackFrom },
		);
	} catch (error) {
		if (error instanceof WebFetchFailure) {
			return failureResult(call.url, error);
		}
		throw error;
	}
}

const FALLBACK_STATUSES = new Set([401, 403, 429, 451]);

// The URL for Kagi to fetch what the direct fetch failed on, without its
// fragment, or undefined when Kagi may not: it takes https URLs only, and the
// URL of a refused address must not leave the machine.
function fallbackUrl(failure: WebFetchFailure): string | undefined {
	const { code, status, url } = failure;
	const eligible =
		code === "extraction_failed" ||
		(code === "http_error" &&
			status !== undefined &&
			(FALLBACK_STATUSES.has(status) || (status >= 500 && status < 600)));
	if (!eligible || url === undefined) return undefined;
	return new URL(url).protocol === "https:" ? cacheKey(url) : undefined;
}

function toKagiFailure(error: unknown) {
	if (error instanceof KagiExtractFailure) return error;
	if (error instanceof KagiApiKeyError) {
		return new KagiExtractFailure(error.code, error.message);
	}
	if (error instanceof TimeoutError) {
		return new KagiExtractFailure("timeout", error.message);
	}
	return new KagiExtractFailure("network_error", networkErrorMessage(error));
}

async function kagiFallback(
	call: WebFetchCall,
	target: string,
	failure: WebFetchFailure,
): Promise<ToolResult> {
	const { url, cacheMaxAge, limits, ctx } = call;
	const key = cacheKey(url);
	if (cacheMaxAge > 0) {
		const cached = cachedKagiExtract(key, cacheMaxAge, ctx);
		if (cached !== undefined) return cachedKagiExtractResult(call, cached);
	}
	const fallbackFrom = failureDetail(
		failure.code,
		failure.message,
		failure.status,
	);
	let page: KagiExtractPage;
	try {
		page = await withTimeout(ctx, limits.kagiTimeoutMs, (signal) =>
			fetchKagiExtract(
				target,
				WEB_FETCH_TOOL_NAME,
				limits.maxBytes,
				ctx,
				signal,
			),
		);
	} catch (error) {
		if (ctx.signal.aborted) throw ctx.signal.reason;
		const kagiFailure = toKagiFailure(error);
		const result = failureResult(url, failure, {
			fallback: failureDetail(
				kagiFailure.code,
				kagiFailure.message,
				kagiFailure.status,
			),
		});
		if (kagiFailure.raw !== undefined) result.raw = kagiFailure.raw;
		return result;
	}
	if (cacheMaxAge > 0) cacheKagiExtract(key, page, fallbackFrom, ctx);
	return kagiExtractResult(call, page, fallbackFrom);
}

function cachedKagiExtractResult(
	call: WebFetchCall,
	cached: CachedKagiExtract,
): Promise<ToolResult> {
	return kagiExtractResult(call, cached, cached.fallbackFrom);
}

export function createWebFetchTool(
	limits: WebFetchLimits = DEFAULT_WEB_FETCH_LIMITS,
): AppTool {
	return defineTool({
		name: WEB_FETCH_TOOL_NAME,
		description:
			"Fetch a web page by URL and return its main content as Markdown, with metadata such as the title and the final URL after redirects. Supports HTML, plain text, JSON (returned as is) and PDF (as the text of each page). Long text is truncated; the result then gives a nextOffset, and calling again with the same url and that offset returns the text that follows.",
		inputSchema,
		optionsSchema,
		async execute(input, options, ctx) {
			ctx.signal.throwIfAborted();
			const { url, offset } = input;
			const { maxChars, cacheMaxAge, kagiExtractFallback } = options;
			const call = { url, offset, maxChars, cacheMaxAge, limits, ctx };
			const cached = cacheMaxAge > 0 ? cachedPage(call) : undefined;
			// A page Kagi fetched before is read again from the cache, so that
			// reading on from an offset fetches nothing and is not charged again.
			if (cached === undefined && kagiExtractFallback && cacheMaxAge > 0) {
				const extracted = cachedKagiExtract(cacheKey(url), cacheMaxAge, ctx);
				if (extracted !== undefined) {
					return cachedKagiExtractResult(call, extracted);
				}
			}
			let failure: WebFetchFailure;
			try {
				return await withTimeout(ctx, limits.timeoutMs, async (signal) => {
					const page = await loadPage(call, cached, signal);
					return await pageResult(call, page, signal);
				});
			} catch (error) {
				if (ctx.signal.aborted) throw ctx.signal.reason;
				failure =
					error instanceof TimeoutError
						? new WebFetchFailure("timeout", error.message)
						: toFailure(error);
			}
			const target = kagiExtractFallback ? fallbackUrl(failure) : undefined;
			if (target === undefined) return failureResult(url, failure);
			return kagiFallback(call, target, failure);
		},
	});
}

export const webFetchTool = createWebFetchTool();
