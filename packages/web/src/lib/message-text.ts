import type { ContentPart } from "./api-types.ts";

// The text parts as written (Markdown for assistant replies); reasoning and
// attachments are left out.
export function messageText(content: readonly ContentPart[]): string {
	return content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
}
