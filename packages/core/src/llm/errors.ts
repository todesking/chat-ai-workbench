import {
	APICallError,
	InvalidResponseDataError,
	JSONParseError,
	StreamProviderError,
	TypeValidationError,
} from "ai";
import type { JsonValue } from "../settings.ts";
import {
	isAbortError,
	isQuotaError,
	providerErrorCode,
	RETRYABLE_STATUSES,
} from "./recording-fetch.ts";
import type { LlmError, LlmErrorCode } from "./types.ts";

export class LlmConfigError extends Error {
	override name = "LlmConfigError";
}

function toJson(value: unknown): JsonValue | undefined {
	if (value === undefined) return undefined;
	try {
		const text = JSON.stringify(value);
		return text === undefined ? undefined : JSON.parse(text);
	} catch {
		return String(value);
	}
}

// Provider error bodies are kept as parsed JSON when possible, else as text.
export function parseErrorBody(
	body: string | undefined,
): JsonValue | undefined {
	if (body === undefined || body === "") return undefined;
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}

export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

// Points to the usage page when the ChatGPT plan's usage limit was reached.
export function errorMessageWithHint(
	message: string,
	body: string | undefined,
): string {
	if (body?.includes("subscription_sharing_usage_limit_exceeded") !== true) {
		return message;
	}
	const sentence = /[.!?]$/.test(message) ? message : `${message}.`;
	return `${sentence} Check your ChatGPT plan usage at ${CHATGPT_USAGE_URL}`;
}

// Some error bodies have the form {"detail": "..."} instead of {"error": ...}.
function detailMessage(details: JsonValue | undefined): string | undefined {
	if (typeof details !== "object" || details === null) return undefined;
	if (Array.isArray(details) || "error" in details) return undefined;
	const detail = details.detail;
	return typeof detail === "string" && detail !== "" ? detail : undefined;
}

export function codeForStatus(status: number, body?: string): LlmErrorCode {
	const known = body === undefined ? undefined : providerErrorCode(body);
	if (known !== undefined) return known;
	if (status === 429) return "rate_limited";
	if (status === 401 || status === 403) return "authentication_failed";
	if (status >= 500 || status === 529) return "server_error";
	if (status >= 400 && status !== 408 && status !== 409) {
		return "invalid_request";
	}
	return "http_error";
}

export function isRetryableStatus(status: number, body?: string): boolean {
	return (
		RETRYABLE_STATUSES.has(status) &&
		!(body !== undefined && isQuotaError(body))
	);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function normalizeError(error: unknown, signal?: AbortSignal): LlmError {
	if (isAbortError(error) || signal?.aborted) {
		return { code: "aborted", message: "Generation aborted", retryable: false };
	}
	if (error instanceof LlmConfigError) {
		return { code: "invalid_config", message: error.message, retryable: false };
	}
	if (APICallError.isInstance(error)) {
		const status = error.statusCode;
		const details = parseErrorBody(error.responseBody);
		if (status === undefined) {
			return {
				code: "network_error",
				message: messageOf(error.cause ?? error),
				...(details === undefined ? {} : { details }),
				retryable: true,
			};
		}
		if (status >= 200 && status < 300) {
			// The response started but its body failed (e.g. connection lost).
			const cause = error.cause;
			return {
				code: "stream_error",
				message:
					cause === undefined
						? error.message
						: `${error.message}: ${messageOf(cause)}`,
				status,
				retryable: true,
			};
		}
		const message =
			detailMessage(details) ??
			(error.message === "" ? `HTTP ${status}` : error.message);
		return {
			code: codeForStatus(status, error.responseBody),
			message: errorMessageWithHint(message, error.responseBody),
			status,
			...(details === undefined ? {} : { details }),
			retryable: isRetryableStatus(status, error.responseBody),
		};
	}
	if (StreamProviderError.isInstance(error)) {
		const details = toJson(error.data);
		const body = details === undefined ? undefined : JSON.stringify(details);
		// e.g. the ChatGPT plan's usage limit in a response.failed event.
		const known = body === undefined ? undefined : providerErrorCode(body);
		return {
			code: known ?? "stream_error",
			message: errorMessageWithHint(error.message, body),
			...(error.statusCode === undefined ? {} : { status: error.statusCode }),
			...(details === undefined ? {} : { details }),
			retryable: known === undefined ? error.isRetryable : false,
		};
	}
	if (
		JSONParseError.isInstance(error) ||
		TypeValidationError.isInstance(error) ||
		InvalidResponseDataError.isInstance(error)
	) {
		return {
			code: "invalid_response",
			message: error.message,
			retryable: false,
		};
	}
	if (error instanceof TypeError) {
		return {
			code: "network_error",
			message: messageOf(error),
			retryable: true,
		};
	}
	return { code: "unknown", message: messageOf(error), retryable: false };
}
