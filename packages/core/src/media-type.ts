export const PDF_MEDIA_TYPE = "application/pdf";

const EXTENSION_MEDIA_TYPES: Readonly<Record<string, string>> = {
	md: "text/markdown",
	markdown: "text/markdown",
	txt: "text/plain",
	csv: "text/csv",
	json: "application/json",
	html: "text/html",
	pdf: PDF_MEDIA_TYPE,
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

// Whether a document of this media type is text, whose text can be edited.
export function isTextMediaType(mediaType: string): boolean {
	return /^text\/[^/\s]+$/.test(mediaType) || mediaType === "application/json";
}

function extensionOf(fileName: string): string | undefined {
	const dot = fileName.lastIndexOf(".");
	return dot === -1 ? undefined : fileName.slice(dot + 1).toLowerCase();
}

export type UploadMediaTypeResult =
	| { mediaType: string }
	| { error: "unsupported"; mediaType: string }
	| { error: "unknown" };

// The media type of an uploaded file, from its Content-Type (without
// parameters), or from the file name's extension when the Content-Type is
// missing or application/octet-stream; an error when it is not one that
// `isSupported` accepts, or cannot be determined.
export function uploadMediaType(
	contentType: string | null | undefined,
	fileName: string,
	isSupported: (mediaType: string) => boolean,
): UploadMediaTypeResult {
	const declared = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
	if (
		declared !== undefined &&
		declared !== "" &&
		declared !== "application/octet-stream"
	) {
		return isSupported(declared)
			? { mediaType: declared }
			: { error: "unsupported", mediaType: declared };
	}
	const extension = extensionOf(fileName);
	const mediaType =
		extension === undefined ? undefined : EXTENSION_MEDIA_TYPES[extension];
	if (mediaType === undefined || !isSupported(mediaType)) {
		return { error: "unknown" };
	}
	return { mediaType };
}
