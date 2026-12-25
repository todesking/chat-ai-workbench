import { KagiApiKeyError } from "../kagi.ts";
import { networkErrorMessage } from "../network-error.ts";
import { TimeoutError, withTimeout } from "../timeout.ts";
import type { ToolResult } from "../types.ts";
import type { WebFetchCall } from "./call.ts";
import { failureResult, type WebFetchFailure } from "./errors.ts";
import {
	type CachedKagiExtract,
	cachedKagiExtract,
	cacheKagiExtract,
	failureDetail,
	fetchKagiExtract,
	KagiExtractFailure,
	type KagiExtractPage,
} from "./kagi-extract.ts";
import { WEB_FETCH_TOOL_NAME } from "./limits.ts";
import { cacheKey } from "./page.ts";
import { kagiExtractResult } from "./text-result.ts";

const FALLBACK_STATUSES = new Set([401, 403, 429, 451]);

// The URL for Kagi to fetch what the direct fetch failed on, without its
// fragment, or undefined when Kagi may not: it takes https URLs only, and the
// URL of a refused address must not leave the machine.
export function fallbackUrl(failure: WebFetchFailure): string | undefined {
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

export async function kagiFallback(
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

export function cachedKagiExtractResult(
	call: WebFetchCall,
	cached: CachedKagiExtract,
): Promise<ToolResult> {
	return kagiExtractResult(call, cached, cached.fallbackFrom);
}
