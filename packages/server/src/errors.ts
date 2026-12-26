import {
	ApiKeyError,
	AttachmentError,
	ConfigStoreError,
	DocumentError,
	GenerationRequestError,
	ImportError,
	type Logger,
	MessageError,
	RepositoryError,
	SecretsFileError,
} from "@caw/core";
import { type ApiErrorCode, type JsonValue, SettingsError } from "@caw/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";

export type ErrorBody = {
	error: { code: ApiErrorCode; message: string; details?: JsonValue };
};

export class ApiError extends Error {
	override name = "ApiError";
	readonly status: ContentfulStatusCode;
	readonly code: ApiErrorCode;
	readonly details: JsonValue | undefined;

	constructor(
		status: ContentfulStatusCode,
		code: ApiErrorCode,
		message: string,
		details?: JsonValue,
	) {
		super(message);
		this.status = status;
		this.code = code;
		this.details = details;
	}

	toBody(): ErrorBody {
		return {
			error: {
				code: this.code,
				message: this.message,
				...(this.details === undefined ? {} : { details: this.details }),
			},
		};
	}
}

export function notFound(message: string): ApiError {
	return new ApiError(404, "not_found", message);
}

function zodIssuesWithCodes(error: ZodError): JsonValue {
	return error.issues.map((issue) => ({
		path: issue.path.map((p) => (typeof p === "symbol" ? String(p) : p)),
		code: issue.code,
		message: issue.message,
	}));
}

export function validationError(error: ZodError, target?: string): ApiError {
	const first = error.issues[0];
	const where =
		first === undefined || first.path.length === 0
			? ""
			: `${first.path.map(String).join(".")}: `;
	return new ApiError(
		400,
		"validation_error",
		`Invalid request${target === undefined ? "" : ` ${target}`}: ${where}${first?.message ?? "validation failed"}`,
		{
			...(target === undefined ? {} : { target }),
			issues: zodIssuesWithCodes(error),
		},
	);
}

const HTTP_EXCEPTION_CODES: Partial<Record<number, ApiErrorCode>> = {
	400: "bad_request",
	404: "not_found",
	405: "method_not_allowed",
	413: "payload_too_large",
	415: "unsupported_media_type",
};

export function toApiError(error: unknown, logger: Logger): ApiError {
	if (error instanceof ApiError) return error;
	if (error instanceof HTTPException) {
		const status = error.status;
		return new ApiError(
			status,
			HTTP_EXCEPTION_CODES[status] ?? "http_error",
			error.message,
		);
	}
	if (error instanceof ZodError) return validationError(error);
	if (error instanceof RepositoryError) {
		switch (error.code) {
			case "not_found":
				return new ApiError(404, "not_found", error.message);
			case "invalid_cursor":
			case "invalid_query":
			case "invalid_reference":
			case "invalid_aside":
				return new ApiError(400, error.code, error.message);
			case "immutable":
			case "not_deleted":
			case "project_deleted":
				return new ApiError(409, error.code, error.message);
		}
	}
	if (error instanceof ImportError) {
		return new ApiError(409, error.code, error.message, {
			conversationId: error.conversationId,
		});
	}
	if (error instanceof AttachmentError) {
		switch (error.code) {
			case "unsupported_media_type":
				return new ApiError(415, error.code, error.message);
			case "file_too_large":
				return new ApiError(413, error.code, error.message);
			case "invalid_file":
				return new ApiError(400, error.code, error.message);
		}
	}
	if (error instanceof DocumentError) {
		switch (error.code) {
			case "unsupported_media_type":
				return new ApiError(415, error.code, error.message);
			case "document_too_large":
				return new ApiError(413, error.code, error.message);
			case "invalid_document":
				return new ApiError(400, error.code, error.message);
			case "document_not_editable":
				return new ApiError(409, error.code, error.message);
		}
	}
	if (error instanceof GenerationRequestError) {
		const status =
			error.code === "provider_not_found" ||
			error.code === "parent_streaming" ||
			error.code === "title_generation_running"
				? 409
				: error.code === "shutting_down"
					? 503
					: 400;
		return new ApiError(status, error.code, error.message);
	}
	if (error instanceof MessageError) {
		return new ApiError(400, error.code, error.message);
	}
	if (error instanceof SettingsError) {
		return error.code === "invalid_settings"
			? new ApiError(400, error.code, error.message, {
					issues: error.issues ?? [],
				})
			: new ApiError(409, error.code, error.message);
	}
	if (error instanceof ConfigStoreError) {
		const issues = { issues: error.issues ?? [] };
		switch (error.code) {
			case "provider-not-found":
			case "preset-not-found":
				return new ApiError(404, "not_found", error.message);
			case "validation":
				return new ApiError(400, "validation_error", error.message, issues);
			case "config-invalid":
				return new ApiError(409, "config_invalid", error.message, issues);
		}
	}
	if (error instanceof SecretsFileError) {
		return new ApiError(409, "secrets_invalid", error.message);
	}
	if (error instanceof ApiKeyError) {
		return new ApiError(409, "api_key_unavailable", error.message, {
			reason: error.code,
		});
	}
	logger.warn(
		`Unhandled error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
	);
	return new ApiError(500, "internal_error", "Internal server error");
}

export function errorResponse(c: Context, error: ApiError): Response {
	return c.json(error.toBody(), error.status);
}
