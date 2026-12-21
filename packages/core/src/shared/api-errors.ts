import * as z from "zod";
import { JsonValueSchema } from "./json-value.ts";

// Every `error.code` the HTTP API can return. The codes of failed
// generations (`generation.error.code`) are not listed: they include values
// from providers.
export const ApiErrorCodeSchema = z.enum([
	// Request validation and HTTP errors.
	"validation_error",
	"bad_request",
	"not_found",
	"method_not_allowed",
	"payload_too_large",
	"unsupported_media_type",
	"http_error",
	"internal_error",
	// Rejected Host or Origin headers.
	"forbidden_host",
	"forbidden_origin",
	// Stored data.
	"invalid_cursor",
	"invalid_query",
	"invalid_reference",
	"immutable",
	"not_deleted",
	"project_deleted",
	// Imported conversations.
	"already_imported",
	// Project documents.
	"document_too_large",
	"invalid_document",
	"document_not_editable",
	// Attachments.
	"file_too_large",
	"invalid_file",
	// Starting generations.
	"empty_request",
	"invalid_generation_position",
	"provider_not_found",
	"parent_streaming",
	"invalid_aside",
	"invalid_sources",
	"empty_conversation",
	"title_generation_running",
	"shutting_down",
	// Generation settings.
	"settings_not_configured",
	"invalid_settings",
	// Configuration and credentials.
	"config_invalid",
	"secrets_invalid",
	"api_key_unavailable",
	"invalid_provider_type",
	// Provider model list requests.
	"aborted",
	"network_error",
	"rate_limited",
	"quota_exceeded",
	"authentication_failed",
	"invalid_request",
	"server_error",
	"stream_error",
	"invalid_response",
	"invalid_config",
	"unknown",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

// The body of an error response, given the codes a route may return (listed
// in the OpenAPI document as an enum).
export function apiErrorBodySchema(codes: readonly ApiErrorCode[]) {
	return z.object({
		error: z.object({
			code: z.enum(codes),
			message: z.string(),
			details: JsonValueSchema.optional(),
		}),
	});
}
