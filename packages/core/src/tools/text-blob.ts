import type { ToolResultBlob } from "@caw/shared";
import type { ToolContext } from "./types.ts";

// Saves the text as UTF-8.
export async function saveTextBlob(
	ctx: ToolContext,
	text: string,
	mediaType: string,
): Promise<ToolResultBlob> {
	const bytes = new TextEncoder().encode(text);
	return { blobHash: await ctx.saveBlob(bytes, mediaType), mediaType };
}
