import type { GenerationEvent } from "@caw/shared";

// The toast for a title generation event: only failures are reported
// (an aborted generation is not).
export function titleRegenerationError(event: GenerationEvent): string | null {
	return event.type === "error"
		? `Failed to regenerate the title: ${event.error.message}`
		: null;
}
