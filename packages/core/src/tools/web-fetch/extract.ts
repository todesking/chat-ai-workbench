import sniffHTMLEncoding from "html-encoding-sniffer";

export type ContentType = {
	// Lowercased, without parameters.
	mediaType: string;
	charset?: string;
};

export function parseContentType(
	header: string | null,
): ContentType | undefined {
	if (header === null) return undefined;
	const [type = "", ...params] = header.split(";");
	const mediaType = type.trim().toLowerCase();
	if (mediaType === "") return undefined;
	let charset: string | undefined;
	for (const param of params) {
		const index = param.indexOf("=");
		if (index === -1) continue;
		if (param.slice(0, index).trim().toLowerCase() !== "charset") continue;
		const value = param
			.slice(index + 1)
			.trim()
			.replace(/^"(.*)"$/, "$1");
		if (value !== "") charset = value;
		break;
	}
	return charset === undefined ? { mediaType } : { mediaType, charset };
}

export const HTML_MEDIA_TYPES = ["text/html", "application/xhtml+xml"];
export const TEXT_MEDIA_TYPES = ["text/plain", "text/markdown"];

function decode(bytes: Uint8Array, encoding: string): string {
	try {
		return new TextDecoder(encoding).decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}

function bomEncoding(bytes: Uint8Array): string | undefined {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return "utf-8";
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
	return undefined;
}

// Uses the BOM, then the Content-Type charset, then (for HTML) the
// `<meta charset>` / `http-equiv` declaration, and falls back to UTF-8.
export function decodeBody(
	bytes: Uint8Array,
	contentType: ContentType,
): string {
	if (HTML_MEDIA_TYPES.includes(contentType.mediaType)) {
		const encoding = sniffHTMLEncoding(bytes, {
			transportLayerEncodingLabel: contentType.charset,
			defaultEncoding: "UTF-8",
		});
		return decode(bytes, encoding);
	}
	return decode(bytes, bomEncoding(bytes) ?? contentType.charset ?? "utf-8");
}
