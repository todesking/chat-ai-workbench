import { DocumentError } from "@caw/core";
import type { DocumentErrorCode } from "@caw/core/testing";
import { describe, expect, it, vi } from "vitest";
import { toApiError } from "./errors.ts";

describe("toApiError", () => {
	it.each<[DocumentErrorCode, number]>([
		["unsupported_media_type", 415],
		["document_too_large", 413],
		["invalid_document", 400],
		["document_not_editable", 409],
	])("maps the document error %s to %i", (code, status) => {
		const logger = { warn: vi.fn() };
		const error = toApiError(new DocumentError(code, "message"), logger);
		expect(error).toMatchObject({ status, code, message: "message" });
		expect(logger.warn).not.toHaveBeenCalled();
	});
});
