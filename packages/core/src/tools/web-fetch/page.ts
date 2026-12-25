import type { ToolResultBlob } from "@caw/shared";
import * as z from "zod";
import { CachedBlobSchema, readCachedBlob } from "../blob-cache.ts";
import { discardBody, readBodyWithin } from "../response-body.ts";
import type { ToolFetchResponse } from "../types.ts";
import { ipLiteral, isBlockedAddress } from "./address.ts";
import type { WebFetchCall } from "./call.ts";
import { WebFetchFailure } from "./errors.ts";
import { parseContentType } from "./extract.ts";
import { BlockedAddressError } from "./guarded-fetch.ts";
import { declaredKind, type PageType, pageType } from "./page-type.ts";

const REQUEST_HEADERS = {
	"user-agent":
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
	accept:
		"text/html,application/xhtml+xml,text/markdown;q=0.9,text/plain;q=0.9,application/json;q=0.8,application/xml;q=0.8,text/xml;q=0.8,application/pdf;q=0.8,*/*;q=0.1",
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function isHttpUrl(value: string): boolean {
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

const CachedResponseSchema = CachedBlobSchema.extend({
	finalUrl: z.string(),
	status: z.number().int(),
	// The Content-Type header, kept apart from the blob's media type because
	// blobs are deduplicated by content.
	contentType: z.string(),
});
type CachedResponse = z.infer<typeof CachedResponseSchema>;

// The URL without its fragment.
export function cacheKey(url: string): string {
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

type FetchedPage = {
	finalUrl: string;
	response: ToolFetchResponse;
};

async function fetchFollowingRedirects(
	{ url, limits, ctx }: WebFetchCall,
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

export type PageResponse = {
	finalUrl: string;
	status: number;
	type: PageType;
	bytes: Uint8Array;
	raw: ToolResultBlob;
	fetchedAt: string;
	cached: boolean;
};

async function fetchPage(
	call: WebFetchCall,
	signal: AbortSignal,
): Promise<PageResponse> {
	const { limits, ctx } = call;
	const fetchedAt = ctx.now().toISOString();
	const { finalUrl, response } = await fetchFollowingRedirects(call, signal);
	const status = response.status;
	if (status < 200 || status >= 300) {
		await discardBody(response);
		throw new WebFetchFailure("http_error", `HTTP status ${status}`, {
			status,
			url: finalUrl,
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
	const bytes = await readBodyWithin(response, maxBytes, signal, () =>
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

export function cachedPage({
	url,
	cacheMaxAge,
	ctx,
}: WebFetchCall): PageResponse | undefined {
	const entry = readCachedBlob(
		ctx,
		cacheKey(url),
		CachedResponseSchema,
		cacheMaxAge,
	);
	if (entry === undefined) return undefined;
	const { value, bytes } = entry;
	const type = pageType(value.contentType, bytes);
	if (type === undefined) return undefined;
	return {
		finalUrl: value.finalUrl,
		status: value.status,
		type,
		bytes,
		raw: { blobHash: value.rawBlobHash, mediaType: value.contentType },
		fetchedAt: value.fetchedAt,
		cached: true,
	};
}

// Fetches the page and caches the response when it was not in the cache.
export async function loadPage(
	call: WebFetchCall,
	cached: PageResponse | undefined,
	signal: AbortSignal,
): Promise<PageResponse> {
	if (cached !== undefined) return cached;
	const page = await fetchPage(call, signal);
	if (call.cacheMaxAge > 0) {
		const value: CachedResponse = {
			finalUrl: page.finalUrl,
			status: page.status,
			contentType: page.raw.mediaType,
			rawBlobHash: page.raw.blobHash,
			fetchedAt: page.fetchedAt,
		};
		call.ctx.cache.set(cacheKey(call.url), value);
	}
	return page;
}
