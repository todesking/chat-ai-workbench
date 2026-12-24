import type { ParsedLocation } from "@tanstack/react-router";

// Identifies a history entry (kept across reloads by the history state).
export function historyKey(
	location: Pick<ParsedLocation, "state" | "href">,
): string {
	return location.state.__TSR_key ?? location.href;
}
