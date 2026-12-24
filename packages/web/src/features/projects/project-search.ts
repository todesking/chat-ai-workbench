// The project page's URL search: the tab shown below the composer (Chats
// when absent).
export type ProjectSearch = { tab?: "documents" };

export function validateProjectSearch(
	search: Record<string, unknown>,
): ProjectSearch {
	return search.tab === "documents" ? { tab: "documents" } : {};
}
