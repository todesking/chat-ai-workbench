import type { GenerationEvent } from "@caw/core/shared";
import { apiCall, client } from "./api.ts";

export function startTitleRegeneration(conversationId: string) {
	return apiCall(
		client.api.conversations[":id"]["title-generations"].$post({
			param: { id: conversationId },
		}),
	);
}

// The toast for a title generation event: only failures are reported
// (an aborted generation is not).
export function titleRegenerationError(event: GenerationEvent): string | null {
	return event.type === "error"
		? `Failed to regenerate the title: ${event.error.message}`
		: null;
}
