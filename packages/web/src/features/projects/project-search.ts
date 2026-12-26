// The project page's URL search: the tab shown below the composer (Chats
// when absent).
export type ProjectSearch = { tab?: "documents" | "system-prompt" };

export function validateProjectSearch(
	search: Record<string, unknown>,
): ProjectSearch {
	const { tab } = search;
	return tab === "documents" || tab === "system-prompt" ? { tab } : {};
}
