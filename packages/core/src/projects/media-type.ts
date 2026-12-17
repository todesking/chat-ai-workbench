import { DocumentError } from "./errors.ts";

export const PDF_MEDIA_TYPE = "application/pdf";

const EXTENSION_MEDIA_TYPES: Readonly<Record<string, string>> = {
	md: "text/markdown",
	markdown: "text/markdown",
	txt: "text/plain",
	csv: "text/csv",
	json: "application/json",
	html: "text/html",
	pdf: PDF_MEDIA_TYPE,
};

// Whether a document of this media type is text, whose text can be edited.
export function isTextMediaType(mediaType: string): boolean {
	return /^text\/[^/\s]+$/.test(mediaType) || mediaType === "application/json";
}

function isSupported(mediaType: string): boolean {
	return isTextMediaType(mediaType) || mediaType === PDF_MEDIA_TYPE;
}

function extensionOf(fileName: string): string | undefined {
	const dot = fileName.lastIndexOf(".");
	return dot === -1 ? undefined : fileName.slice(dot + 1).toLowerCase();
}

// The media type of an uploaded document, from its Content-Type (without
// parameters), or from the file name's extension when the Content-Type is
// missing or application/octet-stream. Throws DocumentError
// unsupported_media_type when it is neither text nor PDF.
export function documentMediaType(
	contentType: string | null | undefined,
	fileName: string,
): string {
	const declared = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
	if (
		declared !== undefined &&
		declared !== "" &&
		declared !== "application/octet-stream"
	) {
		if (isSupported(declared)) return declared;
		throw new DocumentError(
			"unsupported_media_type",
			`Unsupported document type: ${declared} (text and PDF are supported)`,
		);
	}
	const extension = extensionOf(fileName);
	const mediaType =
		extension === undefined ? undefined : EXTENSION_MEDIA_TYPES[extension];
	if (mediaType === undefined) {
		throw new DocumentError(
			"unsupported_media_type",
			`The type of ${JSON.stringify(fileName)} could not be determined (text and PDF are supported)`,
		);
	}
	return mediaType;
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
