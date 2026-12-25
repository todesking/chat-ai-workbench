import {
	type ContentType,
	HTML_MEDIA_TYPES,
	parseContentType,
	TEXT_MEDIA_TYPES,
} from "./extract.ts";

export type PageKind = "html" | "text" | "pdf";

export type PageType = { kind: PageKind; contentType: ContentType };

const PDF_MEDIA_TYPES = ["application/pdf", "application/x-pdf"];
const OCTET_STREAM_MEDIA_TYPES = [
	"application/octet-stream",
	"binary/octet-stream",
];

const PDF_SIGNATURE = "%PDF-";
const PDF_SIGNATURE_WINDOW = 1024;

function hasPdfSignature(bytes: Uint8Array): boolean {
	const head = new TextDecoder("latin1").decode(
		bytes.subarray(0, PDF_SIGNATURE_WINDOW),
	);
	return head.includes(PDF_SIGNATURE);
}

export function isJsonMediaType(mediaType: string): boolean {
	return (
		mediaType === "application/json" ||
		mediaType === "text/json" ||
		mediaType.endsWith("+json")
	);
}

export function isXmlMediaType(mediaType: string): boolean {
	return (
		mediaType === "application/xml" ||
		mediaType === "text/xml" ||
		mediaType.endsWith("+xml")
	);
}

// The kind of page for a Content-Type header, or "octet-stream" when the
// body decides it. Undefined when the type is not handled.
export function declaredKind(
	contentType: ContentType | undefined,
): PageKind | "octet-stream" | undefined {
	if (contentType === undefined) return undefined;
	const { mediaType } = contentType;
	if (HTML_MEDIA_TYPES.includes(mediaType)) return "html";
	if (
		TEXT_MEDIA_TYPES.includes(mediaType) ||
		isJsonMediaType(mediaType) ||
		isXmlMediaType(mediaType)
	) {
		return "text";
	}
	if (PDF_MEDIA_TYPES.includes(mediaType)) return "pdf";
	if (OCTET_STREAM_MEDIA_TYPES.includes(mediaType)) return "octet-stream";
	return undefined;
}

// Used both for fetched responses and cached ones. An octet-stream body is a
// PDF when `%PDF-` appears within its first 1024 bytes.
export function pageType(
	header: string | null,
	bytes: Uint8Array,
): PageType | undefined {
	const contentType = parseContentType(header);
	const declared = declaredKind(contentType);
	if (contentType === undefined || declared === undefined) return undefined;
	if (declared !== "octet-stream") return { kind: declared, contentType };
	return hasPdfSignature(bytes) ? { kind: "pdf", contentType } : undefined;
}
