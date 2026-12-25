import type { JsonObject } from "@caw/shared";
import { networkErrorMessage } from "../network-error.ts";
import type { ToolResult } from "../types.ts";
import { findBlockedAddressError } from "./guarded-fetch.ts";

export type WebFetchErrorCode =
	| "invalid_url"
	| "blocked_address"
	| "too_many_redirects"
	| "http_error"
	| "unsupported_type"
	| "too_large"
	| "extraction_failed"
	| "invalid_offset"
	| "timeout"
	| "network_error";

export class WebFetchFailure extends Error {
	readonly code: WebFetchErrorCode;
	readonly status: number | undefined;
	readonly raw: ToolResult["raw"];
	readonly output: JsonObject | undefined;
	// The URL whose response failed, after redirects.
	readonly url: string | undefined;

	constructor(
		code: WebFetchErrorCode,
		message: string,
		extra: {
			status?: number;
			raw?: ToolResult["raw"];
			output?: JsonObject;
			url?: string;
		} = {},
	) {
		super(message);
		this.code = code;
		this.status = extra.status;
		this.raw = extra.raw;
		this.output = extra.output;
		this.url = extra.url;
	}
}

export function toFailure(error: unknown): WebFetchFailure {
	if (error instanceof WebFetchFailure) return error;
	const blocked = findBlockedAddressError(error);
	if (blocked !== undefined) {
		return new WebFetchFailure("blocked_address", blocked.message);
	}
	return new WebFetchFailure("network_error", networkErrorMessage(error));
}

export function failureResult(
	url: string,
	failure: WebFetchFailure,
	extra: JsonObject = {},
): ToolResult {
	const output: JsonObject = {
		url,
		error: failure.code,
		message: failure.message,
	};
	if (failure.status !== undefined) output.status = failure.status;
	if (failure.output !== undefined) Object.assign(output, failure.output);
	Object.assign(output, extra);
	const result: ToolResult = { output, isError: true };
	if (failure.raw !== undefined) result.raw = failure.raw;
	return result;
}
