import type { FilePart } from "@caw/core/shared";
import type { ContentPart } from "./api-types.ts";
import { messageSources, textWithCitationLinks } from "./citations.ts";

// The attached files of a message.
export function messageFiles(content: readonly ContentPart[]): FilePart[] {
	return content.flatMap((part) => (part.type === "file" ? [part] : []));
}

// The text parts as written (Markdown for assistant replies); reasoning,
// attachments and tool parts are left out.
export function messageText(content: readonly ContentPart[]): string {
	return content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
}

// The text that "Copy" puts on the clipboard: `messageText` with the citation
// markers replaced by links to their sources.
export function messageCopyText(content: readonly ContentPart[]): string {
	return textWithCitationLinks(messageText(content), messageSources(content));
}

// A quote on one line, for headings and lists that clamp it.
export function quotePreview(quote: string): string {
	return quote.replace(/\s+/g, " ").trim();
}

// "1 aside", "3 asides".
export function countLabel(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
