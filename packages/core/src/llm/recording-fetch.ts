import type { GenerationAttempt, ResponseChunk } from "../shared/generation.ts";
import type { JsonObject } from "../shared/json-value.ts";
import { applyMergePatch } from "../shared/merge-patch.ts";
import type {
	FetchFunction,
	LlmErrorCode,
	LlmRawData,
	RetryOptions,
} from "./types.ts";

export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
	408, 409, 429, 500, 502, 503, 504, 529,
]);
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_DELAY_MS = 1000;
export const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;

const MAX_ERROR_TEXT = 2000;
const ERROR_CODE_PATTERN = /"(?:code|type)"\s*:\s*"([\w.-]+)"/g;

// Provider error codes whose meaning the HTTP status does not tell (or that
// arrive inside a stream with no status of their own).
const PROVIDER_ERROR_CODES: ReadonlyMap<string, LlmErrorCode> = new Map([
	["insufficient_quota", "quota_exceeded"],
	// The ChatGPT plan's usage limit.
	["subscription_sharing_usage_limit_exceeded", "quota_exceeded"],
	["subscription_sharing_unsupported_capability", "invalid_request"],
	["subscription_sharing_invalid_user", "authentication_failed"],
	["chatpass_v2_scope_not_authorized", "authentication_failed"],
	["chatpass_v2_invalid_authorization_context", "authentication_failed"],
]);

// The error code for a known `code` / `type` in a provider's error body.
export function providerErrorCode(body: string): LlmErrorCode | undefined {
	for (const match of body.matchAll(ERROR_CODE_PATTERN)) {
		const code = PROVIDER_ERROR_CODES.get(match[1] ?? "");
		if (code !== undefined) return code;
	}
	return undefined;
}

export function isQuotaError(body: string): boolean {
	return providerErrorCode(body) === "quota_exceeded";
}

// Milliseconds requested by `retry-after-ms` / `retry-after`, if any.
export function parseRetryAfter(
	headers: Headers,
	now: number,
): number | undefined {
	const ms = headers.get("retry-after-ms");
	if (ms !== null && ms.trim() !== "") {
		const value = Number(ms);
		if (Number.isFinite(value)) return Math.max(0, value);
	}
	const header = headers.get("retry-after");
	if (header === null || header.trim() === "") return undefined;
	const seconds = Number(header);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const date = Date.parse(header);
	if (Number.isNaN(date)) return undefined;
	return Math.max(0, date - now);
}

export function isAbortError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "AbortError" ||
			error.name === "ResponseAborted" ||
			error.name === "TimeoutError")
	);
}

function abortReason(signal: AbortSignal): unknown {
	return (
		signal.reason ??
		new DOMException("This operation was aborted", "AbortError")
	);
}

export function sleep(ms: number, signal: AbortSignal | undefined) {
	return new Promise<void>((resolve, reject) => {
		if (signal?.aborted) {
			reject(abortReason(signal));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			if (signal !== undefined) reject(abortReason(signal));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function truncate(text: string): string {
	return text.length > MAX_ERROR_TEXT
		? `${text.slice(0, MAX_ERROR_TEXT)}...`
		: text;
}

function errorMessage(error: unknown): string {
	if (!(error instanceof Error)) return String(error);
	const cause = error.cause;
	return cause instanceof Error
		? `${error.message}: ${cause.message}`
		: error.message;
}

function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function patchBody(body: string, extraBody: JsonObject | undefined): string {
	if (extraBody === undefined) return body;
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return body;
	}
	if (!isJsonObject(parsed)) return body;
	return JSON.stringify(applyMergePatch(parsed, extraBody));
}

export type RecordingFetchOptions = {
	fetch: FetchFunction;
	extraBody?: JsonObject;
	signal?: AbortSignal;
	retry?: RetryOptions;
	now: () => number;
	random: () => number;
	onRetry: (event: {
		attempt: number;
		delayMs: number;
		reason: string;
	}) => void;
};

// A fetch for the AI SDK providers that applies extraBody, retries transient
// failures before the response starts, and records the raw exchange.
export class RecordingFetch {
	readonly #options: RecordingFetchOptions;
	readonly #startedAt: number;
	#requestBody: string | undefined;
	readonly #chunks: ResponseChunk[] = [];
	readonly #attempts: GenerationAttempt[] = [];

	constructor(options: RecordingFetchOptions) {
		this.#options = options;
		this.#startedAt = options.now();
	}

	raw(): LlmRawData {
		return {
			requestBody: this.#requestBody,
			responseChunks: [...this.#chunks],
			attempts: this.#attempts.map((attempt) => ({ ...attempt })),
		};
	}

	readonly fetch: FetchFunction = async (input, init) => {
		const options = this.#options;
		const maxRetries = options.retry?.maxRetries ?? DEFAULT_MAX_RETRIES;
		const baseDelayMs = options.retry?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
		const maxRetryAfterMs =
			options.retry?.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
		const signal = init?.signal ?? options.signal;
		let body = init?.body;
		if (typeof body === "string") {
			body = patchBody(body, options.extraBody);
			this.#requestBody = body;
		}
		const request = { ...init, body };

		for (let retry = 0; ; retry++) {
			const attempt: GenerationAttempt = { startedAt: options.now() };
			this.#attempts.push(attempt);
			const backoff = () =>
				Math.round(baseDelayMs * 2 ** retry * (0.8 + 0.4 * options.random()));
			const wait = async (delayMs: number, reason: string) => {
				options.onRetry({ attempt: retry + 1, delayMs, reason });
				await sleep(delayMs, signal ?? undefined);
			};

			let response: Response;
			try {
				response = await options.fetch(input, request);
			} catch (error) {
				attempt.finishedAt = options.now();
				attempt.error = errorMessage(error);
				if (isAbortError(error) || signal?.aborted || retry >= maxRetries) {
					throw error;
				}
				await wait(backoff(), `network error: ${attempt.error}`);
				continue;
			}
			attempt.status = response.status;
			if (response.ok) return this.#recordStream(response, attempt);

			let text: string;
			try {
				text = await response.text();
			} catch (error) {
				attempt.finishedAt = options.now();
				attempt.error = errorMessage(error);
				throw error;
			}
			attempt.finishedAt = options.now();
			attempt.error = `HTTP ${response.status}${text === "" ? "" : `: ${truncate(text)}`}`;
			const retryAfter = parseRetryAfter(response.headers, options.now());
			const canRetry =
				retry < maxRetries &&
				RETRYABLE_STATUSES.has(response.status) &&
				!isQuotaError(text) &&
				(retryAfter === undefined || retryAfter <= maxRetryAfterMs);
			if (!canRetry) {
				if (text !== "") this.#record(text);
				return new Response(text === "" ? null : text, {
					status: response.status,
					statusText: response.statusText,
					headers: response.headers,
				});
			}
			await wait(retryAfter ?? backoff(), `HTTP ${response.status}`);
		}
	};

	#record(data: string): void {
		this.#chunks.push({ t: this.#options.now() - this.#startedAt, data });
	}

	#recordStream(response: Response, attempt: GenerationAttempt): Response {
		const source = response.body;
		if (source === null) {
			attempt.finishedAt = this.#options.now();
			return response;
		}
		const reader = source.getReader();
		const decoder = new TextDecoder();
		const finish = (error?: unknown) => {
			if (attempt.finishedAt !== undefined) return;
			attempt.finishedAt = this.#options.now();
			if (error !== undefined) attempt.error = errorMessage(error);
		};
		const body = new ReadableStream<Uint8Array>({
			pull: async (controller) => {
				try {
					const { done, value } = await reader.read();
					if (done) {
						const rest = decoder.decode();
						if (rest !== "") this.#record(rest);
						finish();
						controller.close();
						return;
					}
					const text = decoder.decode(value, { stream: true });
					if (text !== "") this.#record(text);
					controller.enqueue(value);
				} catch (error) {
					finish(error);
					controller.error(error);
				}
			},
			cancel: (reason) => {
				finish(reason ?? new Error("Response body cancelled"));
				return reader.cancel(reason);
			},
		});
		return new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}
}
