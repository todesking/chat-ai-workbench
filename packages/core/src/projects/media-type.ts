import {
	isTextMediaType,
	PDF_MEDIA_TYPE,
	uploadMediaType,
} from "../media-type.ts";
import { DocumentError } from "./errors.ts";

function isSupportedDocument(mediaType: string): boolean {
	return isTextMediaType(mediaType) || mediaType === PDF_MEDIA_TYPE;
}

// The media type of an uploaded document (see uploadMediaType). Throws
// DocumentError unsupported_media_type when it is neither text nor PDF.
export function documentMediaType(
	contentType: string | null | undefined,
	fileName: string,
): string {
	const result = uploadMediaType(contentType, fileName, isSupportedDocument);
	if (!("error" in result)) return result.mediaType;
	throw new DocumentError(
		"unsupported_media_type",
		result.error === "unsupported"
			? `Unsupported document type: ${result.mediaType} (text and PDF are supported)`
			: `The type of ${JSON.stringify(fileName)} could not be determined (text and PDF are supported)`,
	);
}

// The media type of a document created as text without one.
export function defaultTextMediaType(name: string): string {
	return /\.md$/i.test(name) ? "text/markdown" : "text/plain";
}

// The media type of a text document created or given as text. Throws
// DocumentError unsupported_media_type for types other than text.
export function textDocumentMediaType(mediaType: string): string {
	const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (!isTextMediaType(type)) {
		throw new DocumentError(
			"unsupported_media_type",
			`Not a text media type: ${mediaType}`,
		);
	}
	return type;
}
