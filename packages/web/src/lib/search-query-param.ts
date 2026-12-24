// A search query from the URL. The router parses numeric-looking values (and
// `true` / `false`) as JSON, so those are turned back into text.
export function searchQueryParam(value: unknown): string | undefined {
	if (typeof value === "string") return value === "" ? undefined : value;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (typeof value === "boolean") return String(value);
	return undefined;
}
