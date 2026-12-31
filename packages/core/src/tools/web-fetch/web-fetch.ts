import * as z from "zod";
import { TimeoutError, withTimeout } from "../timeout.ts";
import { type AppTool, defineTool } from "../types.ts";
import { failureResult, toFailure, WebFetchFailure } from "./errors.ts";
import { cachedKagiExtract } from "./kagi-extract.ts";
import {
	cachedKagiExtractResult,
	fallbackUrl,
	kagiFallback,
} from "./kagi-fallback.ts";
import {
	DEFAULT_WEB_FETCH_LIMITS,
	WEB_FETCH_TOOL_NAME,
	type WebFetchLimits,
} from "./limits.ts";
import { cachedPage, cacheKey, isHttpUrl, loadPage } from "./page.ts";
import { pageResult } from "./text-result.ts";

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

export function createWebFetchTool(
	limits: WebFetchLimits = DEFAULT_WEB_FETCH_LIMITS,
): AppTool {
	return defineTool({
		name: WEB_FETCH_TOOL_NAME,
		description:
			"Fetch a web page by URL and return its main content as Markdown, with metadata such as the title and the final URL after redirects. Supports HTML, plain text, JSON (returned as is) and PDF (as the text of each page). Long text is truncated; the result then gives a nextOffset, and calling again with the same url and that offset returns the text that follows.",
		inputSchema,
		optionsSchema,
		givesSources: true,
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
