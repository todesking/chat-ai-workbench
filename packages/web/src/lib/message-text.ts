import type { ContentPart } from "./api-types.ts";

// The text parts as written (Markdown for assistant replies); reasoning,
// attachments and tool parts are left out.
export function messageText(content: readonly ContentPart[]): string {
	return content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
}

// A quote on one line, for headings and lists that clamp it.
export function quotePreview(quote: string): string {
	return quote.replace(/\s+/g, " ").trim();
}

// "1 aside", "3 asides".
export function countLabel(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
