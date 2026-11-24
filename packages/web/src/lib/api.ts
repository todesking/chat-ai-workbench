import type { AppType } from "@caw/server";
import {
	type ClientResponse,
	DetailedError,
	hc,
	parseResponse,
} from "hono/client";

export const client = hc<AppType>("/");

// Mirrors the server's error envelope: `{ error: { code, message, details? } }`.
export class ApiError extends Error {
	override name = "ApiError";
	readonly status: number;
	readonly code: string;
	readonly details: unknown;

	constructor(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	) {
		super(message);
		this.status = status;
		this.code = code;
		this.details = details;
	}

	get isClientError(): boolean {
		return this.status >= 400 && this.status < 500;
	}
}

type ErrorEnvelope = {
	error: { code: string; message: string; details?: unknown };
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
	if (!isRecord(value) || !isRecord(value.error)) return false;
	return (
		typeof value.error.code === "string" &&
		typeof value.error.message === "string"
	);
}

export function toApiError(error: unknown): ApiError {
	if (error instanceof ApiError) return error;
	if (error instanceof DetailedError) {
		const status = typeof error.statusCode === "number" ? error.statusCode : 0;
		const data: unknown = isRecord(error.detail)
			? error.detail.data
			: undefined;
		if (isErrorEnvelope(data)) {
			return new ApiError(
				status,
				data.error.code,
				data.error.message,
				data.error.details,
			);
		}
		return new ApiError(status, "http_error", error.message);
	}
	if (error instanceof Error) {
		return new ApiError(0, "network_error", error.message);
	}
	return new ApiError(0, "unknown_error", String(error));
}

// Resolves to the typed success body, or throws an ApiError.
export async function apiCall<T extends ClientResponse<unknown>>(
	response: T | Promise<T>,
) {
	try {
		return await parseResponse(response);
	} catch (error) {
		throw toApiError(error);
	}
}

export function errorMessage(error: unknown): string {
	return toApiError(error).message;
}
