import type { GenerationEvent } from "@caw/shared";

// The error to tell of for a title generation event: only failures are
// reported (an aborted generation is not).
export function titleRegenerationError(event: GenerationEvent): string | null {
	return event.type === "error" ? event.error.message : null;
}
