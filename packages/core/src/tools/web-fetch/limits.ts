export const WEB_FETCH_TOOL_NAME = "web_fetch";

export type WebFetchLimits = {
	timeoutMs: number;
	// For HTML and text.
	maxBytes: number;
	maxPdfBytes: number;
	maxRedirects: number;
	// For the Kagi Extract fallback, timed apart from the direct fetch.
	kagiTimeoutMs: number;
};

export const DEFAULT_WEB_FETCH_LIMITS: WebFetchLimits = {
	timeoutMs: 20_000,
	maxBytes: 5 * 1024 * 1024,
	maxPdfBytes: 20 * 1024 * 1024,
	maxRedirects: 5,
	kagiTimeoutMs: 20_000,
};
