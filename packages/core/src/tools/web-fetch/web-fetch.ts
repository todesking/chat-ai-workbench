import * as z from "zod";
import type { ToolResultBlob } from "../../shared/content.ts";
import type { JsonObject } from "../../shared/json-value.ts";
import { discardBody, readBody } from "../response-body.ts";
import {
	defineTool,
	type Tool,
	type ToolContext,
	type ToolFetchResponse,
	type ToolResult,
} from "../types.ts";
import { ipLiteral, isBlockedAddress } from "./address.ts";
import {
	type ContentType,
	decodeBody,
	HTML_MEDIA_TYPES,
	parseContentType,
	TEXT_MEDIA_TYPES,
} from "./extract.ts";
import {
	BlockedAddressError,
	findBlockedAddressError,
} from "./guarded-fetch.ts";

export const WEB_FETCH_DEFAULT_MAX_CHARS = 100_000;
export const WEB_FETCH_DEFAULT_CACHE_MAX_AGE = 86_400;

export type WebFetchLimits = {
	timeoutMs: number;
	// For HTML and text.
	maxBytes: number;
	maxPdfBytes: number;
	maxRedirects: number;
};

export const DEFAULT_WEB_FETCH_LIMITS: WebFetchLimits = {
	timeoutMs: 20_000,
	maxBytes: 5 * 1024 * 1024,
	maxPdfBytes: 20 * 1024 * 1024,
	maxRedirects: 5,
};

const REQUEST_HEADERS = {
	"user-agent":
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
	accept:
		"text/html,application/xhtml+xml,text/markdown;q=0.9,text/plain;q=0.9,application/json;q=0.8,application/xml;q=0.8,text/xml;q=0.8,application/pdf;q=0.8,*/*;q=0.1",
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type WebFetchErrorCode =
	| "invalid_url"
	| "blocked_address"
	| "too_many_redirects"
	| "http_error"
	| "unsupported_type"
	| "too_large"
	| "extraction_failed"
	| "invalid_offset"
	| "timeout"
	| "network_error";

class WebFetchFailure extends Error {
	readonly code: WebFetchErrorCode;
	readonly status: number | undefined;
	readonly raw: ToolResult["raw"];
	readonly output: JsonObject | undefined;

	constructor(
		code: WebFetchErrorCode,
		message: string,
		extra: {
			status?: number;
			raw?: ToolResult["raw"];
			output?: JsonObject;
		} = {},
	) {
		super(message);
		this.code = code;
		this.status = extra.status;
		this.raw = extra.raw;
		this.output = extra.output;
	}
}

function isHttpUrl(value: string): boolean {
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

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
});

const CachedResponseSchema = z.object({
	finalUrl: z.string(),
	status: z.number().int(),
	// The Content-Type header, kept apart from the blob's media type because
	// blobs are deduplicated by content.
	contentType: z.string(),
	rawBlobHash: z.string(),
	fetchedAt: z.iso.datetime(),
});
type CachedResponse = z.infer<typeof CachedResponseSchema>;

// The URL without its fragment.
function cacheKey(url: string): string {
	const parsed = new URL(url);
	parsed.hash = "";
	return parsed.href;
}

function checkDestination(url: string): void {
	if (!isHttpUrl(url)) {
		throw new WebFetchFailure(
			"invalid_url",
			`Not an http or https URL: ${url}`,
		);
	}
	const literal = ipLiteral(new URL(url).hostname);
	if (literal !== undefined && isBlockedAddress(literal)) {
		throw new BlockedAddressError(literal, literal);
	}
}

function tooLarge(maxBytes: number, status: number): WebFetchFailure {
	return new WebFetchFailure(
		"too_large",
		`The response body exceeds ${maxBytes} bytes`,
		{ status },
	);
}

type BodyRange = { text: string; nextOffset: number | null };

// The part of `text` from the code point `offset`, at most `maxChars` code
// points long. When the rest does not fit, it ends after the last line break
// in it if that keeps at least half of `maxChars`.
function bodyRange(text: string, offset: number, maxChars: number): BodyRange {
	const limit = offset + maxChars;
	let index = 0;
	let position = 0;
	let start = 0;
	let lineEnd: { index: number; position: number } | undefined;
	for (const char of text) {
		if (index === offset) start = position;
		if (index === limit) {
			const cut =
				lineEnd !== undefined && lineEnd.index - offset >= maxChars / 2
					? lineEnd
					: { index, position };
			return { text: text.slice(start, cut.position), nextOffset: cut.index };
		}
		index++;
		position += char.length;
		if (char === "\n") lineEnd = { index, position };
	}
	return { text: text.slice(start), nextOffset: null };
}

function countCodePoints(text: string): number {
	let count = 0;
	for (const _ of text) count++;
	return count;
}

type FetchedPage = {
	finalUrl: string;
	response: ToolFetchResponse;
};

async function fetchFollowingRedirects(
	url: string,
	limits: WebFetchLimits,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<FetchedPage> {
	let current = url;
	for (let redirects = 0; ; redirects++) {
		checkDestination(current);
		const response = await ctx.fetch(current, {
			headers: { ...REQUEST_HEADERS },
			redirect: "manual",
			signal,
		});
		const location = response.headers.get("location");
		if (!REDIRECT_STATUSES.has(response.status) || location === null) {
			return { finalUrl: current, response };
		}
		await discardBody(response);
		if (redirects >= limits.maxRedirects) {
			throw new WebFetchFailure(
				"too_many_redirects",
				`More than ${limits.maxRedirects} redirects`,
				{ status: response.status },
			);
		}
		try {
			current = new URL(location, current).href;
		} catch {
			throw new WebFetchFailure(
				"invalid_url",
				`Invalid redirect location: ${location}`,
				{ status: response.status },
			);
		}
	}
}

type PageKind = "html" | "text" | "pdf";

type PageType = { kind: PageKind; contentType: ContentType };

const PDF_MEDIA_TYPES = ["application/pdf", "application/x-pdf"];
const OCTET_STREAM_MEDIA_TYPES = [
	"application/octet-stream",
	"binary/octet-stream",
];

const PDF_SIGNATURE = "%PDF-";
const PDF_SIGNATURE_WINDOW = 1024;

function hasPdfSignature(bytes: Uint8Array): boolean {
	const head = new TextDecoder("latin1").decode(
		bytes.subarray(0, PDF_SIGNATURE_WINDOW),
	);
	return head.includes(PDF_SIGNATURE);
}

function isJsonMediaType(mediaType: string): boolean {
	return (
		mediaType === "application/json" ||
		mediaType === "text/json" ||
		mediaType.endsWith("+json")
	);
}

function isXmlMediaType(mediaType: string): boolean {
	return (
		mediaType === "application/xml" ||
		mediaType === "text/xml" ||
		mediaType.endsWith("+xml")
	);
}

// The kind of page for a Content-Type header, or "octet-stream" when the
// body decides it. Undefined when the type is not handled.
function declaredKind(
	contentType: ContentType | undefined,
): PageKind | "octet-stream" | undefined {
	if (contentType === undefined) return undefined;
	const { mediaType } = contentType;
	if (HTML_MEDIA_TYPES.includes(mediaType)) return "html";
	if (
		TEXT_MEDIA_TYPES.includes(mediaType) ||
		isJsonMediaType(mediaType) ||
		isXmlMediaType(mediaType)
	) {
		return "text";
	}
	if (PDF_MEDIA_TYPES.includes(mediaType)) return "pdf";
	if (OCTET_STREAM_MEDIA_TYPES.includes(mediaType)) return "octet-stream";
	return undefined;
}

// Used both for fetched responses and cached ones. An octet-stream body is a
// PDF when `%PDF-` appears within its first 1024 bytes.
function pageType(
	header: string | null,
	bytes: Uint8Array,
): PageType | undefined {
	const contentType = parseContentType(header);
	const declared = declaredKind(contentType);
	if (contentType === undefined || declared === undefined) return undefined;
	if (declared !== "octet-stream") return { kind: declared, contentType };
	return hasPdfSignature(bytes) ? { kind: "pdf", contentType } : undefined;
}

function unsupportedType(
	header: string | null,
	status: number,
	detail?: string,
) {
	return new WebFetchFailure(
		"unsupported_type",
		`Unsupported content type: ${header ?? "(none)"}${detail === undefined ? "" : ` (${detail})`}`,
		{ status },
	);
}

type PageResponse = {
	finalUrl: string;
	status: number;
	type: PageType;
	bytes: Uint8Array;
	raw: ToolResultBlob;
	fetchedAt: string;
	cached: boolean;
};

async function fetchPage(
	url: string,
	limits: WebFetchLimits,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<PageResponse> {
	const fetchedAt = ctx.now().toISOString();
	const { finalUrl, response } = await fetchFollowingRedirects(
		url,
		limits,
		ctx,
		signal,
	);
	const status = response.status;
	if (status < 200 || status >= 300) {
		await discardBody(response);
		throw new WebFetchFailure("http_error", `HTTP status ${status}`, {
			status,
		});
	}
	const contentTypeHeader = response.headers.get("content-type");
	const declared = declaredKind(parseContentType(contentTypeHeader));
	if (declared === undefined) {
		await discardBody(response);
		throw unsupportedType(contentTypeHeader, status);
	}
	// An octet-stream body may be a PDF, so it gets the PDF limit until read.
	const maxBytes =
		declared === "html" || declared === "text"
			? limits.maxBytes
			: limits.maxPdfBytes;
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await discardBody(response);
		throw tooLarge(maxBytes, status);
	}

	const bytes = await readBody(response, maxBytes, signal, () =>
		tooLarge(maxBytes, status),
	);
	const type = pageType(contentTypeHeader, bytes);
	if (type === undefined) {
		throw unsupportedType(contentTypeHeader, status, "the body is not a PDF");
	}
	const rawMediaType = contentTypeHeader ?? type.contentType.mediaType;
	const raw = {
		blobHash: await ctx.saveBlob(bytes, rawMediaType),
		mediaType: rawMediaType,
	};
	return {
		finalUrl,
		status,
		type,
		bytes,
		raw,
		fetchedAt,
		cached: false,
	};
}

function cachedPage(
	url: string,
	maxAge: number,
	ctx: ToolContext,
): PageResponse | undefined {
	const parsed = CachedResponseSchema.safeParse(ctx.cache.get(cacheKey(url)));
	if (!parsed.success) return undefined;
	const value = parsed.data;
	const age = ctx.now().getTime() - Date.parse(value.fetchedAt);
	if (!(age < maxAge * 1000)) return undefined;
	const blob = ctx.readBlob(value.rawBlobHash);
	if (blob === undefined) return undefined;
	const type = pageType(value.contentType, blob.data);
	if (type === undefined) return undefined;
	return {
		finalUrl: value.finalUrl,
		status: value.status,
		type,
		bytes: blob.data,
		raw: { blobHash: value.rawBlobHash, mediaType: value.contentType },
		fetchedAt: value.fetchedAt,
		cached: true,
	};
}

async function loadPage(
	url: string,
	maxAge: number,
	limits: WebFetchLimits,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<PageResponse> {
	if (maxAge > 0) {
		const cached = cachedPage(url, maxAge, ctx);
		if (cached !== undefined) return cached;
	}
	const page = await fetchPage(url, limits, ctx, signal);
	if (maxAge > 0) {
		const value: CachedResponse = {
			finalUrl: page.finalUrl,
			status: page.status,
			contentType: page.raw.mediaType,
			rawBlobHash: page.raw.blobHash,
			fetchedAt: page.fetchedAt,
		};
		ctx.cache.set(cacheKey(url), value);
	}
	return page;
}

type ExtractedBody = { text: string; mediaType: string };

async function extractBody(
	page: PageResponse,
	output: JsonObject,
	signal: AbortSignal,
): Promise<ExtractedBody> {
	const { finalUrl, status, type, raw } = page;
	if (type.kind === "pdf") {
		const { extractPdf } = await import("./pdf.ts");
		const pdf = await extractPdf(page.bytes, signal);
		if ("error" in pdf) {
			throw new WebFetchFailure("extraction_failed", pdf.error, {
				status,
				raw,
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
			{ status, raw },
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

async function pageResult(
	url: string,
	offset: number,
	page: PageResponse,
	maxChars: number,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<ToolResult> {
	const { finalUrl, status, raw } = page;
	const output: JsonObject = { url, finalUrl, status, title: null };
	const { text: markdown, mediaType: bodyMediaType } = await extractBody(
		page,
		output,
		signal,
	);

	const totalChars = countCodePoints(markdown);
	if (offset > 0 && offset >= totalChars) {
		throw new WebFetchFailure(
			"invalid_offset",
			`Offset ${offset} is not before the end of the text, which has ${totalChars} characters`,
			{ status, raw, output: { totalChars } },
		);
	}
	const range = bodyRange(markdown, offset, maxChars);
	const { nextOffset } = range;
	let bodyText = range.text;
	if (offset > 0) {
		bodyText = `[Continued from character ${offset} of ${totalChars}.]\n\n${bodyText}`;
	}
	if (nextOffset !== null) {
		bodyText = `${bodyText}\n\n[Truncated at character ${nextOffset} of ${totalChars}. To read the rest, call web_fetch again with the same url and offset: ${nextOffset}.]`;
	}
	const body = {
		blobHash: await ctx.saveBlob(
			new TextEncoder().encode(bodyText),
			bodyMediaType,
		),
		mediaType: bodyMediaType,
	};
	Object.assign(output, {
		fetchedAt: page.fetchedAt,
		totalChars,
		offset,
		nextOffset,
		truncated: nextOffset !== null,
		cached: page.cached,
	});
	return { output, body, raw };
}

function failureResult(url: string, error: unknown): ToolResult {
	const blocked = findBlockedAddressError(error);
	const failure =
		error instanceof WebFetchFailure
			? error
			: blocked !== undefined
				? new WebFetchFailure("blocked_address", blocked.message)
				: new WebFetchFailure(
						"network_error",
						error instanceof Error
							? [error.message, causeMessage(error)]
									.filter((m) => m !== undefined)
									.join(": ")
							: String(error),
					);
	const output: JsonObject = {
		url,
		error: failure.code,
		message: failure.message,
	};
	if (failure.status !== undefined) output.status = failure.status;
	if (failure.output !== undefined) Object.assign(output, failure.output);
	const result: ToolResult = { output, isError: true };
	if (failure.raw !== undefined) result.raw = failure.raw;
	return result;
}

function causeMessage(error: Error): string | undefined {
	return error.cause instanceof Error ? error.cause.message : undefined;
}

export function createWebFetchTool(
	limits: WebFetchLimits = DEFAULT_WEB_FETCH_LIMITS,
): Tool {
	return defineTool({
		name: "web_fetch",
		description:
			"Fetch a web page by URL and return its main content as Markdown, with metadata such as the title and the final URL after redirects. Supports HTML, plain text, JSON (returned as is) and PDF (as the text of each page). Long text is truncated; the result then gives a nextOffset, and calling again with the same url and that offset returns the text that follows.",
		inputSchema,
		optionsSchema,
		async execute(input, options, ctx) {
			ctx.signal.throwIfAborted();
			const controller = new AbortController();
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				controller.abort(new Error("web_fetch timed out"));
			}, limits.timeoutMs);
			const onAbort = () => controller.abort(ctx.signal.reason);
			ctx.signal.addEventListener("abort", onAbort);
			try {
				const page = await loadPage(
					input.url,
					options.cacheMaxAge,
					limits,
					ctx,
					controller.signal,
				);
				return await pageResult(
					input.url,
					input.offset,
					page,
					options.maxChars,
					ctx,
					controller.signal,
				);
			} catch (error) {
				if (ctx.signal.aborted) throw ctx.signal.reason;
				if (timedOut) {
					return failureResult(
						input.url,
						new WebFetchFailure(
							"timeout",
							`No complete response within ${limits.timeoutMs / 1000} seconds`,
						),
					);
				}
				return failureResult(input.url, error);
			} finally {
				clearTimeout(timer);
				ctx.signal.removeEventListener("abort", onAbort);
			}
		},
	});
}

export const webFetchTool = createWebFetchTool();
