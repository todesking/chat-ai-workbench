import type {
	JsonObject,
	JsonValue,
	ToolResultBlob,
	ToolResultSource,
} from "@caw/shared";
import * as z from "zod";
import {
	type CachedBlob,
	CachedBlobSchema,
	readCachedBlob,
} from "../blob-cache.ts";
import {
	KagiApiKeyError,
	type KagiErrorDetail,
	kagiErrorDetails,
	kagiStatusError,
	parseJsonBytes,
	postToKagi,
	readErrorBody,
} from "../kagi.ts";
import { networkErrorMessage } from "../network-error.ts";
import { readBodyWithin } from "../response-body.ts";
import { markerLine, parsePublishedAt } from "../sources.ts";
import { saveTextBlob } from "../text-blob.ts";
import { TimeoutError, withTimeout } from "../timeout.ts";
import {
	type AppTool,
	defineTool,
	type ToolContext,
	type ToolFetchResponse,
	type ToolResult,
} from "../types.ts";
import { findBlockedAddressError } from "../web-fetch/guarded-fetch.ts";
import { escapeInline, escapeLine } from "./markdown.ts";

const KAGI_SEARCH_TOOL_NAME = "kagi_search";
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

const ResultSchema = z.object({
	url: z.string(),
	title: z.string(),
	snippet: z.string().nullish(),
	time: z.string().nullish(),
});
type SearchResult = z.infer<typeof ResultSchema>;
type CitableResult = SearchResult & { sourceId: string };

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

// The failure for a response with an error status, with Kagi's error details
// when its body has them. The body is not kept: it is not a search result.
async function errorStatusFailure(
	response: ToolFetchResponse,
	limits: KagiSearchLimits,
	signal: AbortSignal,
): Promise<KagiSearchFailure> {
	const { status } = response;
	const bytes = await readErrorBody(response, limits.maxBytes, signal);
	const details = bytes === undefined ? undefined : kagiErrorDetails(bytes);
	const { code, message } = kagiStatusError(status, details);
	return new KagiSearchFailure(code, message, { status, details });
}

async function fetchResponse(
	requestBody: string,
	limits: KagiSearchLimits,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<LoadedResponse> {
	const { response, fetchedAt } = await postToKagi(
		KAGI_SEARCH_URL,
		requestBody,
		KAGI_SEARCH_TOOL_NAME,
		ctx,
		signal,
	);
	const { status } = response;
	const tooLarge = () =>
		new KagiSearchFailure(
			"too_large",
			`The response body exceeds ${limits.maxBytes} bytes`,
			{ status },
		);
	if (status < 200 || status >= 300) {
		throw await errorStatusFailure(response, limits, signal);
	}
	const bytes = await readBodyWithin(
		response,
		limits.maxBytes,
		signal,
		tooLarge,
	);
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
	const entry = readCachedBlob(ctx, key, CachedBlobSchema, maxAge);
	if (entry === undefined) return undefined;
	const { value, bytes } = entry;
	const response = parseResponse(bytes);
	if (response === undefined) return undefined;
	return {
		...response,
		raw: { blobHash: value.rawBlobHash, mediaType: RAW_MEDIA_TYPE },
		rawText: new TextDecoder().decode(bytes),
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
		const value: CachedBlob = {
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
	return withTimeout(ctx, limits.timeoutMs, (signal) =>
		loadResponse(requestBody, maxAge, limits, ctx, signal),
	);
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
	return saveTextBlob(ctx, text, RAW_MEDIA_TYPE);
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
function resultMarkdown(item: CitableResult, number: number): string {
	const marker = `${number}. `;
	const title = escapeInline(oneLine(item.title)) || "(untitled)";
	const lines = [
		`${marker}**${title}**`,
		markerLine(item.sourceId),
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

function resultSource(item: CitableResult): ToolResultSource {
	const title = oneLine(item.title);
	const snippet = oneLine(item.snippet ?? "");
	const publishedAt = parsePublishedAt(item.time);
	return {
		sourceId: item.sourceId,
		url: item.url,
		...(title === "" ? {} : { title }),
		...(snippet === "" ? {} : { snippet }),
		...(publishedAt === undefined ? {} : { publishedAt }),
	};
}

function kagiSearchMarkdown(
	query: string,
	items: readonly CitableResult[],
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
	const items = listing.items
		.slice(offset, offset + limit)
		.map((item, i) => ({ ...item, sourceId: ctx.sourceId("search", i) }));
	const end = offset + limit;
	const nextOffset =
		items.length < limit || (listing.exhausted && listing.items.length <= end)
			? null
			: end;
	const body = await saveTextBlob(
		ctx,
		kagiSearchMarkdown(query, items, offset, listing.items.length, nextOffset),
		BODY_MEDIA_TYPE,
	);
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
	const result: ToolResult = {
		output,
		body,
		raw: await listingRaw(listing.pages, ctx),
	};
	if (items.length > 0) result.sources = items.map(resultSource);
	return result;
}

function toFailure(error: unknown): KagiSearchFailure {
	if (error instanceof KagiSearchFailure) return error;
	if (error instanceof KagiApiKeyError) {
		return new KagiSearchFailure(error.code, error.message);
	}
	if (error instanceof TimeoutError) {
		return new KagiSearchFailure("timeout", error.message);
	}
	const blocked = findBlockedAddressError(error);
	if (blocked !== undefined) {
		return new KagiSearchFailure("blocked_address", blocked.message);
	}
	return new KagiSearchFailure("network_error", networkErrorMessage(error));
}

function failureResult(query: string, failure: KagiSearchFailure): ToolResult {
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
): AppTool {
	return defineTool({
		name: KAGI_SEARCH_TOOL_NAME,
		description:
			"Search the web with Kagi and return a numbered list of results with their titles, URLs and snippets. The results contain only snippets: to read a page, fetch its URL with web_fetch. Each call returns a fixed number of results; when more may be available, the result gives a nextOffset, and calling again with the same query and that offset returns the results that follow.",
		inputSchema,
		optionsSchema,
		givesSources: true,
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
				return failureResult(input.query, toFailure(error));
			}
		},
	});
}

export const kagiSearchTool = createKagiSearchTool();
