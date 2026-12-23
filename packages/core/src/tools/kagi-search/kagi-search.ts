import * as z from "zod";
import type { ToolResultBlob } from "../../shared/content.ts";
import type { JsonObject, JsonValue } from "../../shared/json-value.ts";
import {
	isKagiAuthenticationStatus,
	KagiApiKeyError,
	type KagiErrorDetail,
	kagiApiKey,
	kagiErrorDetails,
	kagiErrorSuffix,
	kagiRequestHeaders,
	parseJsonBytes,
	readErrorBody,
} from "../kagi.ts";
import { discardBody, readBody } from "../response-body.ts";
import {
	defineTool,
	type Tool,
	type ToolContext,
	type ToolFetchResponse,
	type ToolResult,
} from "../types.ts";
import { findBlockedAddressError } from "../web-fetch/guarded-fetch.ts";
import { escapeInline, escapeLine } from "./markdown.ts";

export const KAGI_SEARCH_URL = "https://kagi.com/api/v1/search";
export const KAGI_SEARCH_DEFAULT_LIMIT = 10;
export const KAGI_SEARCH_MAX_LIMIT = 50;
export const KAGI_SEARCH_DEFAULT_CACHE_MAX_AGE = 3600;
// Kagi serves at most this many pages of results for a query.
export const KAGI_SEARCH_MAX_PAGE = 10;

export type KagiSearchLimits = {
	timeoutMs: number;
	maxBytes: number;
};

export const DEFAULT_KAGI_SEARCH_LIMITS: KagiSearchLimits = {
	timeoutMs: 20_000,
	maxBytes: 5 * 1024 * 1024,
};

const RAW_MEDIA_TYPE = "application/json";
const BODY_MEDIA_TYPE = "text/markdown; charset=utf-8";
// Markdown's line break within a paragraph.
const HARD_BREAK = "  \n";

export type KagiSearchErrorCode =
	| "missing_api_key"
	| "api_key_error"
	| "authentication_failed"
	| "http_error"
	| "invalid_response"
	| "too_large"
	| "timeout"
	| "network_error"
	| "blocked_address";

class KagiSearchFailure extends Error {
	readonly code: KagiSearchErrorCode;
	readonly status: number | undefined;
	readonly details: KagiErrorDetail[] | undefined;
	readonly raw: ToolResultBlob | undefined;

	constructor(
		code: KagiSearchErrorCode,
		message: string,
		extra: {
			status?: number;
			details?: KagiErrorDetail[];
			raw?: ToolResultBlob;
		} = {},
	) {
		super(message);
		this.code = code;
		this.status = extra.status;
		this.details = extra.details;
		this.raw = extra.raw;
	}
}

const inputSchema = z.strictObject({
	query: z
		.string()
		.refine((query) => query.trim() !== "", "Must not be empty")
		.describe("The search query."),
	offset: z
		.number()
		.int()
		.nonnegative()
		.default(0)
		.describe(
			"How many results to skip. To read the results that follow a previous result, pass the nextOffset it gave.",
		),
});

const optionsSchema = z.strictObject({
	limit: z
		.number()
		.int()
		.min(1)
		.max(KAGI_SEARCH_MAX_LIMIT)
		.default(KAGI_SEARCH_DEFAULT_LIMIT)
		.meta({
			description: "The number of results a call returns to the model",
		}),
	region: z
		.string()
		.regex(/^[A-Za-z]{2}$/, "Must be an ISO 3166-1 alpha-2 country code")
		.optional()
		.meta({
			description:
				"Search results for this country, as an ISO 3166-1 alpha-2 code (e.g. JP)",
		}),
	safeSearch: z
		.boolean()
		.optional()
		.meta({ description: "Whether to filter out explicit results" }),
	lensId: z
		.string()
		.min(1)
		.optional()
		.meta({ description: "The ID of the Kagi lens to search with" }),
	cacheMaxAge: z
		.number()
		.int()
		.nonnegative()
		.default(KAGI_SEARCH_DEFAULT_CACHE_MAX_AGE)
		.meta({
			description:
				"How long a response is reused for the same request, in seconds; 0 neither reads nor writes the cache",
		}),
});
type KagiSearchOptions = z.infer<typeof optionsSchema>;

const CachedResponseSchema = z.object({
	rawBlobHash: z.string(),
	fetchedAt: z.iso.datetime(),
});
type CachedResponse = z.infer<typeof CachedResponseSchema>;

const ResultSchema = z.object({
	url: z.string(),
	title: z.string(),
	snippet: z.string().nullish(),
	time: z.string().nullish(),
});
type SearchResult = z.infer<typeof ResultSchema>;

const ResponseSchema = z.object({
	data: z.object({
		search: z.array(z.unknown()).nullish(),
		related_search: z.array(z.unknown()).nullish(),
	}),
});

type SearchResponse = {
	results: SearchResult[];
	relatedSearches: string[];
};

type LoadedResponse = SearchResponse & {
	raw: ToolResultBlob;
	rawText: string;
	fetchedAt: string;
	cached: boolean;
};

// The JSON body sent to Kagi for one page; unset options are left out, and
// so is `page` for the first page. Also the cache key.
function kagiSearchRequestBody(
	query: string,
	options: KagiSearchOptions,
	page: number,
): string {
	const filters: JsonObject = {};
	if (options.region !== undefined) filters.region = options.region;
	if (options.safeSearch !== undefined) {
		filters.safe_search = options.safeSearch;
	}
	const body: JsonObject = { query, workflow: "search" };
	if (Object.keys(filters).length > 0) body.filters = filters;
	if (options.lensId !== undefined) body.lens_id = options.lensId;
	if (page > 1) body.page = page;
	return JSON.stringify(body);
}

function results(items: readonly unknown[] | null | undefined) {
	return (items ?? []).flatMap((item) => {
		const parsed = ResultSchema.safeParse(item);
		return parsed.success ? [parsed.data] : [];
	});
}

// Undefined when the bytes are not a Kagi search response.
function parseResponse(bytes: Uint8Array): SearchResponse | undefined {
	const parsed = ResponseSchema.safeParse(parseJsonBytes(bytes));
	if (!parsed.success) return undefined;
	const { data } = parsed.data;
	return {
		results: results(data.search),
		relatedSearches: results(data.related_search)
			.map((result) => result.title)
			.filter((title) => title !== ""),
	};
}

function statusFailure(
	status: number,
	details: KagiErrorDetail[] | undefined,
): KagiSearchFailure {
	const suffix = kagiErrorSuffix(details);
	if (isKagiAuthenticationStatus(status)) {
		return new KagiSearchFailure(
			"authentication_failed",
			`Kagi rejected the API key (HTTP status ${status})${suffix}`,
			{ status, details },
		);
	}
	return new KagiSearchFailure("http_error", `HTTP status ${status}${suffix}`, {
		status,
		details,
	});
}

// The failure for a response with an error status, with Kagi's error details
// when its body has them. The body is not kept: it is not a search result.
async function errorStatusFailure(
	response: ToolFetchResponse,
	limits: KagiSearchLimits,
	signal: AbortSignal,
): Promise<KagiSearchFailure> {
	const bytes = await readErrorBody(response, limits.maxBytes, signal);
	return statusFailure(
		response.status,
		bytes === undefined ? undefined : kagiErrorDetails(bytes),
	);
}

async function apiKeyOf(ctx: ToolContext): Promise<string> {
	try {
		return await kagiApiKey(ctx, "kagi_search");
	} catch (error) {
		if (error instanceof KagiApiKeyError) {
			throw new KagiSearchFailure(error.code, error.message);
		}
		throw error;
	}
}

async function fetchResponse(
	requestBody: string,
	limits: KagiSearchLimits,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<LoadedResponse> {
	const key = await apiKeyOf(ctx);
	signal.throwIfAborted();
	const fetchedAt = ctx.now().toISOString();
	const response = await ctx.fetch(KAGI_SEARCH_URL, {
		method: "POST",
		headers: kagiRequestHeaders(key),
		body: requestBody,
		redirect: "manual",
		signal,
	});
	const { status } = response;
	const tooLarge = () =>
		new KagiSearchFailure(
			"too_large",
			`The response body exceeds ${limits.maxBytes} bytes`,
			{ status },
		);
	if (status < 200 || status >= 300) {
		if (isKagiAuthenticationStatus(status)) ctx.invalidateApiKey();
		throw await errorStatusFailure(response, limits, signal);
	}
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > limits.maxBytes) {
		await discardBody(response);
		throw tooLarge();
	}
	const bytes = await readBody(response, limits.maxBytes, signal, tooLarge);
	const raw = {
		blobHash: await ctx.saveBlob(bytes, RAW_MEDIA_TYPE),
		mediaType: RAW_MEDIA_TYPE,
	};
	const parsed = parseResponse(bytes);
	if (parsed === undefined) {
		throw new KagiSearchFailure(
			"invalid_response",
			"The response is not a Kagi search result",
			{ status, raw },
		);
	}
	return {
		...parsed,
		raw,
		rawText: new TextDecoder().decode(bytes),
		fetchedAt,
		cached: false,
	};
}

function cachedResponse(
	key: string,
	maxAge: number,
	ctx: ToolContext,
): LoadedResponse | undefined {
	const parsed = CachedResponseSchema.safeParse(ctx.cache.get(key));
	if (!parsed.success) return undefined;
	const value = parsed.data;
	const age = ctx.now().getTime() - Date.parse(value.fetchedAt);
	if (!(age < maxAge * 1000)) return undefined;
	const blob = ctx.readBlob(value.rawBlobHash);
	if (blob === undefined) return undefined;
	const response = parseResponse(blob.data);
	if (response === undefined) return undefined;
	return {
		...response,
		raw: { blobHash: value.rawBlobHash, mediaType: RAW_MEDIA_TYPE },
		rawText: new TextDecoder().decode(blob.data),
		fetchedAt: value.fetchedAt,
		cached: true,
	};
}

async function loadResponse(
	requestBody: string,
	maxAge: number,
	limits: KagiSearchLimits,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<LoadedResponse> {
	if (maxAge > 0) {
		const cached = cachedResponse(requestBody, maxAge, ctx);
		if (cached !== undefined) return cached;
	}
	const response = await fetchResponse(requestBody, limits, ctx, signal);
	if (maxAge > 0) {
		const value: CachedResponse = {
			rawBlobHash: response.raw.blobHash,
			fetchedAt: response.fetchedAt,
		};
		ctx.cache.set(requestBody, value);
	}
	return response;
}

// One page, with its own timeout for the request.
async function loadPage(
	requestBody: string,
	maxAge: number,
	limits: KagiSearchLimits,
	ctx: ToolContext,
): Promise<LoadedResponse> {
	const timeout = new AbortController();
	const timer = setTimeout(() => {
		timeout.abort(new Error("kagi_search timed out"));
	}, limits.timeoutMs);
	const signal = AbortSignal.any([ctx.signal, timeout.signal]);
	try {
		return await loadResponse(requestBody, maxAge, limits, ctx, signal);
	} catch (error) {
		if (ctx.signal.aborted) throw ctx.signal.reason;
		if (timeout.signal.aborted) {
			throw new KagiSearchFailure(
				"timeout",
				`No complete response within ${limits.timeoutMs / 1000} seconds`,
			);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

type Listing = {
	// The results of the pages read, without repeated URLs.
	items: SearchResult[];
	pages: LoadedResponse[];
	// Whether no page after those read can add a result.
	exhausted: boolean;
};

// Reads pages from the first until the list has `wanted` results, a page adds
// no new result or the last page Kagi serves has been read.
async function loadListing(
	query: string,
	options: KagiSearchOptions,
	wanted: number,
	limits: KagiSearchLimits,
	ctx: ToolContext,
): Promise<Listing> {
	const items: SearchResult[] = [];
	const urls = new Set<string>();
	const pages: LoadedResponse[] = [];
	for (let page = 1; page <= KAGI_SEARCH_MAX_PAGE; page++) {
		const response = await loadPage(
			kagiSearchRequestBody(query, options, page),
			options.cacheMaxAge,
			limits,
			ctx,
		);
		pages.push(response);
		let added = 0;
		for (const item of response.results) {
			if (urls.has(item.url)) continue;
			urls.add(item.url);
			items.push(item);
			added++;
		}
		if (added === 0) return { items, pages, exhausted: true };
		if (items.length >= wanted) {
			return { items, pages, exhausted: page === KAGI_SEARCH_MAX_PAGE };
		}
	}
	return { items, pages, exhausted: true };
}

async function listingRaw(
	pages: readonly LoadedResponse[],
	ctx: ToolContext,
): Promise<ToolResultBlob> {
	const [first] = pages;
	if (first !== undefined && pages.length === 1) return first.raw;
	const text = `[${pages.map((page) => page.rawText).join(",")}]`;
	return {
		blobHash: await ctx.saveBlob(
			new TextEncoder().encode(text),
			RAW_MEDIA_TYPE,
		),
		mediaType: RAW_MEDIA_TYPE,
	};
}

function oldest(times: readonly string[]): string {
	return times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function resultDate(time: string): string {
	return /^\d{4}-\d{2}-\d{2}/.exec(time)?.[0] ?? time;
}

// A numbered item with the title in bold and each field on a line of its own.
function resultMarkdown(item: SearchResult, number: number): string {
	const marker = `${number}. `;
	const title = escapeInline(oneLine(item.title)) || "(untitled)";
	const lines = [
		`${marker}**${title}**`,
		// In angle brackets the whole URL is the link, whatever it ends with.
		`URL: <${item.url.replace(/[\s<>]/g, encodeURIComponent)}>`,
	];
	if (item.time != null && item.time !== "") {
		lines.push(`Date: ${escapeInline(oneLine(resultDate(item.time)))}`);
	}
	const snippet = escapeLine(oneLine(item.snippet ?? ""));
	if (snippet !== "") lines.push(snippet);
	return lines.join(`${HARD_BREAK}${" ".repeat(marker.length)}`);
}

function kagiSearchMarkdown(
	query: string,
	items: readonly SearchResult[],
	offset: number,
	total: number,
	nextOffset: number | null,
): string {
	if (items.length === 0) {
		const quoted = escapeInline(oneLine(query));
		return offset === 0
			? `No results found for "${quoted}".`
			: `No more results for "${quoted}": the search returned ${total} in all.`;
	}
	const text = items
		.map((item, i) => resultMarkdown(item, offset + i + 1))
		.join("\n\n");
	if (nextOffset === null) return text;
	return `${text}\n\n[More results may be available. To read them, call kagi_search again with the same query and offset: ${nextOffset}.]`;
}

async function searchResult(
	query: string,
	offset: number,
	limit: number,
	listing: Listing,
	ctx: ToolContext,
): Promise<ToolResult> {
	const items = listing.items.slice(offset, offset + limit);
	const end = offset + limit;
	const nextOffset =
		items.length < limit || (listing.exhausted && listing.items.length <= end)
			? null
			: end;
	const body = {
		blobHash: await ctx.saveBlob(
			new TextEncoder().encode(
				kagiSearchMarkdown(
					query,
					items,
					offset,
					listing.items.length,
					nextOffset,
				),
			),
			BODY_MEDIA_TYPE,
		),
		mediaType: BODY_MEDIA_TYPE,
	};
	const output: JsonObject = {
		query,
		offset,
		results: items.length,
		nextOffset,
		cached: listing.pages.every((page) => page.cached),
		fetchedAt: oldest(listing.pages.map((page) => page.fetchedAt)),
	};
	const relatedSearches = listing.pages[0]?.relatedSearches ?? [];
	if (offset === 0 && relatedSearches.length > 0) {
		output.relatedSearches = relatedSearches;
	}
	return { output, body, raw: await listingRaw(listing.pages, ctx) };
}

function causeMessage(error: Error): string | undefined {
	return error.cause instanceof Error ? error.cause.message : undefined;
}

function failureResult(query: string, error: unknown): ToolResult {
	const blocked = findBlockedAddressError(error);
	const failure =
		error instanceof KagiSearchFailure
			? error
			: blocked !== undefined
				? new KagiSearchFailure("blocked_address", blocked.message)
				: new KagiSearchFailure(
						"network_error",
						error instanceof Error
							? [error.message, causeMessage(error)]
									.filter((m) => m !== undefined)
									.join(": ")
							: String(error),
					);
	const detail: JsonObject = { code: failure.code, message: failure.message };
	if (failure.status !== undefined) detail.status = failure.status;
	if (failure.details !== undefined) {
		const details: JsonValue[] = failure.details.map((entry) => ({
			...entry,
		}));
		detail.details = details;
	}
	const result: ToolResult = {
		output: { query, error: detail },
		isError: true,
	};
	if (failure.raw !== undefined) result.raw = failure.raw;
	return result;
}

export function createKagiSearchTool(
	limits: KagiSearchLimits = DEFAULT_KAGI_SEARCH_LIMITS,
): Tool {
	return defineTool({
		name: "kagi_search",
		description:
			"Search the web with Kagi and return a numbered list of results with their titles, URLs and snippets. The results contain only snippets: to read a page, fetch its URL with web_fetch. Each call returns a fixed number of results; when more may be available, the result gives a nextOffset, and calling again with the same query and that offset returns the results that follow.",
		inputSchema,
		optionsSchema,
		async execute(input, options, ctx) {
			ctx.signal.throwIfAborted();
			try {
				const listing = await loadListing(
					input.query,
					options,
					input.offset + options.limit,
					limits,
					ctx,
				);
				return await searchResult(
					input.query,
					input.offset,
					options.limit,
					listing,
					ctx,
				);
			} catch (error) {
				if (ctx.signal.aborted) throw ctx.signal.reason;
				return failureResult(input.query, error);
			}
		},
	});
}

export const kagiSearchTool = createKagiSearchTool();
