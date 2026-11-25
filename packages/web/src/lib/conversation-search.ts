export type ConversationSearch = { m?: string };

export function validateConversationSearch(
	search: Record<string, unknown>,
): ConversationSearch {
	const { m } = search;
	if (typeof m === "string" && m !== "") return { m };
	if (typeof m === "number") return { m: String(m) };
	return {};
}
