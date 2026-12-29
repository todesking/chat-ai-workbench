const TYPE_LABELS = new Map([
	["application/pdf", "PDF"],
	["text/markdown", "Markdown"],
	["text/plain", "Text"],
	["application/json", "JSON"],
	["text/csv", "CSV"],
	["text/html", "HTML"],
]);

// A short name for a document's media type (parameters such as `charset`
// left out), or the media type itself for types without one.
export function documentTypeLabel(mediaType: string): string {
	const essence = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
	return TYPE_LABELS.get(essence) ?? essence;
}

// The types to choose from for a text document: Markdown, Text and the others
// given, such as the document's own.
export function documentTypeOptions(
	mediaTypes: readonly string[],
): { value: string; label: string }[] {
	return [...new Set(["text/markdown", "text/plain", ...mediaTypes])].map(
		(value) => ({ value, label: documentTypeLabel(value) }),
	);
}

export function formatChars(chars: number): string {
	return `${chars.toLocaleString("en-US")} ${chars === 1 ? "char" : "chars"}`;
}

// A document that is not text (a PDF) from which no text could be extracted,
// such as a scan.
export function hasNoText(document: {
	editable: boolean;
	chars: number;
}): boolean {
	return !document.editable && document.chars === 0;
}

const PREVIEW_MAX_LINES = 6;
const PREVIEW_MAX_CHARS = 400;

// The start of a text too long to show whole until expanded, or null when it
// is short enough.
export function textPreview(text: string): string | null {
	const lines = text.split("\n");
	if (lines.length <= PREVIEW_MAX_LINES && text.length <= PREVIEW_MAX_CHARS) {
		return null;
	}
	const head = lines.slice(0, PREVIEW_MAX_LINES).join("\n");
	return `${[...head].slice(0, PREVIEW_MAX_CHARS).join("").trimEnd()}…`;
}
