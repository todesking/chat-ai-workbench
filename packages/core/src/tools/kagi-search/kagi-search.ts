import * as z from "zod";
import { errorMessage } from "../../error-message.ts";
import type { ToolResultBlob } from "../../shared/content.ts";
import type { JsonObject, JsonValue } from "../../shared/json-value.ts";
import { discardBody, readBody } from "../response-body.ts";
import {
	defineTool,
	type Tool,
	type ToolContext,
	type ToolFetchResponse,
	type ToolResult,
} from "../types.ts";
import { findBlockedAddressError } from "../web-fetch/guarded-fetch.ts";

export const KAGI_SEARCH_URL = "https://kagi.com/api/v1/search";
export const KAGI_SEARCH_DEFAULT_LIMIT = 10;
export const KAGI_SEARCH_MAX_LIMIT = 50;
export const KAGI_SEARCH_DEFAULT_CACHE_MAX_AGE = 3600;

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

type KagiErrorDetail = { code?: string; message?: string };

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
});

const optionsSchema = z.strictObject({
	limit: z
		.number()
		.int()
		.min(1)
		.max(KAGI_SEARCH_MAX_LIMIT)
		.default(KAGI_SEARCH_DEFAULT_LIMIT)
		.meta({ description: "The number of results to return" }),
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

const ErrorBodySchema = z.object({
	error: z.array(
		z.object({
			code: z.unknown().optional(),
			message: z.unknown().optional(),
		}),
	),
});

type SearchResponse = {
	results: SearchResult[];
	relatedSearches: string[];
};

type LoadedResponse = SearchResponse & {
	raw: ToolResultBlob;
	fetchedAt: string;
	cached: boolean;
};

// The JSON body sent to Kagi; unset options are left out. Also the cache key.
function kagiSearchRequestBody(
	query: string,
	options: KagiSearchOptions,
): string {
	const filters: JsonObject = {};
	if (options.region !== undefined) filters.region = options.region;
	if (options.safeSearch !== undefined) {
		filters.safe_search = options.safeSearch;
	}
	const body: JsonObject = {
		query,
		workflow: "search",
		limit: options.limit,
	};
	if (Object.keys(filters).length > 0) body.filters = filters;
	if (options.lensId !== undefined) body.lens_id = options.lensId;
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
	let json: unknown;
	try {
		json = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return undefined;
	}
	const parsed = ResponseSchema.safeParse(json);
	if (!parsed.success) return undefined;
	const { data } = parsed.data;
	return {
		results: results(data.search),
		relatedSearches: results(data.related_search)
			.map((result) => result.title)
			.filter((title) => title !== ""),
	};
}

function errorDetails(bytes: Uint8Array): KagiErrorDetail[] | undefined {
	let json: unknown;
	try {
		json = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return undefined;
	}
	const parsed = ErrorBodySchema.safeParse(json);
	if (!parsed.success) return undefined;
	const details = parsed.data.error.map((entry) => {
		const detail: KagiErrorDetail = {};
		if (typeof entry.code === "string") detail.code = entry.code;
		if (typeof entry.message === "string") detail.message = entry.message;
		return detail;
	});
	return details.length === 0 ? undefined : details;
}

function statusFailure(
	status: number,
	details: KagiErrorDetail[] | undefined,
): KagiSearchFailure {
	const messages = (details ?? []).flatMap((detail) =>
		detail.message === undefined ? [] : [detail.message],
	);
	const suffix = messages.length === 0 ? "" : `: ${messages.join("; ")}`;
	if (status === 401 || status === 403) {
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
	let details: KagiErrorDetail[] | undefined;
	try {
		const bytes = await readBody(
			response,
			limits.maxBytes,
			signal,
			() => new Error("Too large"),
		);
		details = errorDetails(bytes);
	} catch (error) {
		if (signal.aborted) throw error;
	}
	return statusFailure(response.status, details);
}

async function apiKeyOf(ctx: ToolContext): Promise<string> {
	let key: string | undefined;
	try {
		key = await ctx.apiKey();
	} catch (error) {
		throw new KagiSearchFailure(
			"api_key_error",
			`Could not resolve the API key of kagi_search: ${errorMessage(error)}`,
		);
	}
	if (key === undefined || key === "") {
		throw new KagiSearchFailure(
			"missing_api_key",
			'No API key is configured for kagi_search. Set tools.kagi_search.apiKey in config.json to { "secret": "<name in secrets.json>" }, { "env": "<environment variable>" } or { "command": ["<argv>", "..."] }.',
		);
	}
	return key;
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
		headers: {
			authorization: `Bearer ${key}`,
			"content-type": "application/json",
			accept: "application/json",
		},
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
		if (status === 401 || status === 403) ctx.invalidateApiKey();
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
	return { ...parsed, raw, fetchedAt, cached: false };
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

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function resultDate(time: string): string {
	return /^\d{4}-\d{2}-\d{2}/.exec(time)?.[0] ?? time;
}

function kagiSearchMarkdown(
	query: string,
	items: readonly SearchResult[],
): string {
	if (items.length === 0) return `No results found for "${oneLine(query)}".`;
	return items
		.map((item, i) => {
			const lines = [
				`${i + 1}. ${oneLine(item.title) || "(untitled)"}`,
				`   URL: ${item.url}`,
			];
			if (item.time != null && item.time !== "") {
				lines.push(`   Date: ${resultDate(item.time)}`);
			}
			const snippet = item.snippet == null ? "" : oneLine(item.snippet);
			if (snippet !== "") lines.push(`   ${snippet}`);
			return lines.join("\n");
		})
		.join("\n\n");
}

async function searchResult(
	query: string,
	response: LoadedResponse,
	ctx: ToolContext,
): Promise<ToolResult> {
	const body = {
		blobHash: await ctx.saveBlob(
			new TextEncoder().encode(kagiSearchMarkdown(query, response.results)),
			BODY_MEDIA_TYPE,
		),
		mediaType: BODY_MEDIA_TYPE,
	};
	const output: JsonObject = {
		query,
		results: response.results.length,
		cached: response.cached,
		fetchedAt: response.fetchedAt,
	};
	if (response.relatedSearches.length > 0) {
		output.relatedSearches = response.relatedSearches;
	}
	return { output, body, raw: response.raw };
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
			"Search the web with Kagi and return a numbered list of results with their titles, URLs and snippets. The results contain only snippets: to read a page, fetch its URL with web_fetch.",
		inputSchema,
		optionsSchema,
		async execute(input, options, ctx) {
			ctx.signal.throwIfAborted();
			const timeout = new AbortController();
			const timer = setTimeout(() => {
				timeout.abort(new Error("kagi_search timed out"));
			}, limits.timeoutMs);
			const signal = AbortSignal.any([ctx.signal, timeout.signal]);
			try {
				const response = await loadResponse(
					kagiSearchRequestBody(input.query, options),
					options.cacheMaxAge,
					limits,
					ctx,
					signal,
				);
				return await searchResult(input.query, response, ctx);
			} catch (error) {
				if (ctx.signal.aborted) throw ctx.signal.reason;
				if (timeout.signal.aborted) {
					return failureResult(
						input.query,
						new KagiSearchFailure(
							"timeout",
							`No complete response within ${limits.timeoutMs / 1000} seconds`,
						),
					);
				}
				return failureResult(input.query, error);
			} finally {
				clearTimeout(timer);
			}
		},
	});
}

export const kagiSearchTool = createKagiSearchTool();
