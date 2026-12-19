import * as z from "zod";
import type { ToolResultBlob } from "../../shared/content.ts";
import type { JsonObject } from "../../shared/json-value.ts";
import {
	isKagiAuthenticationStatus,
	KagiApiKeyError,
	type KagiApiKeyErrorCode,
	kagiApiKey,
	kagiErrorDetails,
	kagiErrorEntries,
	kagiErrorSuffix,
	kagiRequestHeaders,
	parseJsonBytes,
	readErrorBody,
} from "../kagi.ts";
import { discardBody, readBody } from "../response-body.ts";
import type { ToolContext } from "../types.ts";

// The Kagi Extract API client used by web_fetch when a direct fetch fails.

export const KAGI_EXTRACT_URL = "https://kagi.com/api/v1/extract";

const RAW_MEDIA_TYPE = "application/json";

export type KagiExtractErrorCode =
	| KagiApiKeyErrorCode
	| "authentication_failed"
	| "http_error"
	| "invalid_response"
	| "extraction_failed"
	| "too_large"
	| "timeout"
	| "network_error";

export class KagiExtractFailure extends Error {
	readonly code: KagiExtractErrorCode;
	readonly status: number | undefined;
	readonly raw: ToolResultBlob | undefined;

	constructor(
		code: KagiExtractErrorCode,
		message: string,
		extra: { status?: number; raw?: ToolResultBlob } = {},
	) {
		super(message);
		this.code = code;
		this.status = extra.status;
		this.raw = extra.raw;
	}
}

export type KagiExtractPage = {
	// The URL sent to Kagi.
	url: string;
	markdown: string;
	raw: ToolResultBlob;
	fetchedAt: string;
	cached: boolean;
};

const ResponseSchema = z.object({
	data: z.array(z.unknown()),
	errors: z.unknown().optional(),
});

const PageSchema = z.object({
	markdown: z.unknown().optional(),
	error: z.unknown().optional(),
});

type ParsedResponse =
	| { markdown: string }
	| { failure: "invalid_response" }
	| { failure: "extraction_failed"; detail: string | undefined };

function describeError(value: unknown): string {
	if (typeof value === "string") return value;
	const [entry] = kagiErrorEntries([value]) ?? [];
	const text = entry?.message ?? entry?.code;
	return text ?? JSON.stringify(value);
}

function parseResponse(bytes: Uint8Array): ParsedResponse {
	const parsed = ResponseSchema.safeParse(parseJsonBytes(bytes));
	if (!parsed.success) return { failure: "invalid_response" };
	const [first] = parsed.data.data;
	if (first !== undefined) {
		const page = PageSchema.safeParse(first);
		if (!page.success) return { failure: "invalid_response" };
		const { markdown, error } = page.data;
		if (error != null) {
			return { failure: "extraction_failed", detail: describeError(error) };
		}
		if (typeof markdown === "string" && markdown.trim() !== "") {
			return { markdown };
		}
	}
	const suffix = kagiErrorSuffix(kagiErrorEntries(parsed.data.errors));
	return {
		failure: "extraction_failed",
		detail: suffix === "" ? undefined : suffix.slice(2),
	};
}

function extractionFailed(
	url: string,
	detail: string | undefined,
	status: number,
	raw: ToolResultBlob,
): KagiExtractFailure {
	return new KagiExtractFailure(
		"extraction_failed",
		detail === undefined
			? `Kagi Extract returned no content for ${url}`
			: `Kagi Extract could not extract ${url}: ${detail}`,
		{ status, raw },
	);
}

// The page of a response, or the failure it tells.
function responsePage(
	url: string,
	bytes: Uint8Array,
	status: number,
	raw: ToolResultBlob,
): string {
	const parsed = parseResponse(bytes);
	if ("markdown" in parsed) return parsed.markdown;
	if (parsed.failure === "invalid_response") {
		throw new KagiExtractFailure(
			"invalid_response",
			"The response is not a Kagi Extract result",
			{ status, raw },
		);
	}
	throw extractionFailed(url, parsed.detail, status, raw);
}

async function apiKeyOf(ctx: ToolContext, toolName: string): Promise<string> {
	try {
		return await kagiApiKey(ctx, toolName);
	} catch (error) {
		if (error instanceof KagiApiKeyError) {
			throw new KagiExtractFailure(error.code, error.message);
		}
		throw error;
	}
}

async function saveRaw(
	bytes: Uint8Array,
	mediaType: string,
	ctx: ToolContext,
): Promise<ToolResultBlob> {
	return { blobHash: await ctx.saveBlob(bytes, mediaType), mediaType };
}

// Asks Kagi for the page at `url` (https only), with the API key of
// `toolName`.
export async function fetchKagiExtract(
	url: string,
	toolName: string,
	maxBytes: number,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<KagiExtractPage> {
	const key = await apiKeyOf(ctx, toolName);
	signal.throwIfAborted();
	const fetchedAt = ctx.now().toISOString();
	const response = await ctx.fetch(KAGI_EXTRACT_URL, {
		method: "POST",
		headers: kagiRequestHeaders(key),
		body: JSON.stringify({ pages: [{ url }] }),
		redirect: "manual",
		signal,
	});
	const { status } = response;
	if (status < 200 || status >= 300) {
		if (isKagiAuthenticationStatus(status)) ctx.invalidateApiKey();
		const bytes = await readErrorBody(response, maxBytes, signal);
		const details = bytes === undefined ? undefined : kagiErrorDetails(bytes);
		const raw =
			bytes === undefined
				? undefined
				: await saveRaw(
						bytes,
						response.headers.get("content-type") ?? RAW_MEDIA_TYPE,
						ctx,
					);
		const suffix = kagiErrorSuffix(details);
		throw isKagiAuthenticationStatus(status)
			? new KagiExtractFailure(
					"authentication_failed",
					`Kagi rejected the API key (HTTP status ${status})${suffix}`,
					{ status, raw },
				)
			: new KagiExtractFailure("http_error", `HTTP status ${status}${suffix}`, {
					status,
					raw,
				});
	}
	const tooLarge = () =>
		new KagiExtractFailure(
			"too_large",
			`The response body exceeds ${maxBytes} bytes`,
			{ status },
		);
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await discardBody(response);
		throw tooLarge();
	}
	const bytes = await readBody(response, maxBytes, signal, tooLarge);
	const raw = await saveRaw(bytes, RAW_MEDIA_TYPE, ctx);
	const markdown = responsePage(url, bytes, status, raw);
	return { url, markdown, raw, fetchedAt, cached: false };
}

const FailureDetailSchema = z.object({
	error: z.string(),
	message: z.string(),
	status: z.number().int().optional(),
});

const CachedExtractSchema = z.object({
	url: z.string(),
	rawBlobHash: z.string(),
	fetchedAt: z.iso.datetime(),
	fallbackFrom: FailureDetailSchema,
});

export function failureDetail(
	error: string,
	message: string,
	status: number | undefined,
): JsonObject {
	const detail: JsonObject = { error, message };
	if (status !== undefined) detail.status = status;
	return detail;
}

// Kept apart from the keys of directly fetched responses.
function extractCacheKey(key: string): string {
	return `kagi-extract:${key}`;
}

export type CachedKagiExtract = KagiExtractPage & { fallbackFrom: JsonObject };

// `key` is the cache key of the requested URL. Undefined when there is no
// value younger than `maxAge` seconds or its blob is gone.
export function cachedKagiExtract(
	key: string,
	maxAge: number,
	ctx: ToolContext,
): CachedKagiExtract | undefined {
	const parsed = CachedExtractSchema.safeParse(
		ctx.cache.get(extractCacheKey(key)),
	);
	if (!parsed.success) return undefined;
	const value = parsed.data;
	const age = ctx.now().getTime() - Date.parse(value.fetchedAt);
	if (!(age < maxAge * 1000)) return undefined;
	const blob = ctx.readBlob(value.rawBlobHash);
	if (blob === undefined) return undefined;
	const response = parseResponse(blob.data);
	if (!("markdown" in response)) return undefined;
	const { error, message, status } = value.fallbackFrom;
	return {
		url: value.url,
		markdown: response.markdown,
		raw: { blobHash: value.rawBlobHash, mediaType: RAW_MEDIA_TYPE },
		fetchedAt: value.fetchedAt,
		cached: true,
		fallbackFrom: failureDetail(error, message, status),
	};
}

export function cacheKagiExtract(
	key: string,
	page: KagiExtractPage,
	fallbackFrom: JsonObject,
	ctx: ToolContext,
): void {
	ctx.cache.set(extractCacheKey(key), {
		url: page.url,
		rawBlobHash: page.raw.blobHash,
		fetchedAt: page.fetchedAt,
		fallbackFrom,
	});
}
