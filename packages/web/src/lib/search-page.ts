import { type ConversationSearchHit, splitSearchQuery } from "@caw/core/shared";
import type { ConversationSearch } from "./conversation-search.ts";

// The search page's URL search: the query as typed.
export type SearchPageSearch = { q?: string };

// How long the search page waits after typing before it searches.
export const SEARCH_DEBOUNCE_MS = 300;

export const SEARCH_PAGE_SIZE = 20;

// A search query from the URL. The router parses numeric-looking values (and
// `true` / `false`) as JSON, so those are turned back into text.
export function searchQueryParam(value: unknown): string | undefined {
	if (typeof value === "string") return value === "" ? undefined : value;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (typeof value === "boolean") return String(value);
	return undefined;
}

export function validateSearchPageSearch(
	search: Record<string, unknown>,
): SearchPageSearch {
	const q = searchQueryParam(search.q);
	return q === undefined ? {} : { q };
}

// Whether the query has a term to search for (blank queries are not sent).
export function hasSearchTerms(q: string | undefined): q is string {
	return q !== undefined && splitSearchQuery(q).length > 0;
}

export function searchTitleLink(conversationId: string, q: string) {
	return {
		to: "/c/$conversationId",
		params: { conversationId },
		search: { q } satisfies ConversationSearch,
	} as const;
}

// The conversation page opened at a hit: `hit` scrolls to the message, and
// the branch or aside containing it is chosen with `m` / `aside` when it is
// not on the displayed branch.
export function searchHitLink(
	conversationId: string,
	hit: Pick<ConversationSearchHit, "messageId" | "branch" | "asideSource">,
	q: string,
) {
	const { messageId } = hit;
	let search: ConversationSearch;
	switch (hit.branch) {
		case "active":
			search = { hit: messageId, q };
			break;
		case "other":
			search = { m: messageId, hit: messageId, q };
			break;
		case "aside": {
			const source = hit.asideSource;
			search =
				source === null || source.onActiveBranch
					? { aside: messageId, hit: messageId, q }
					: { m: source.id, aside: messageId, hit: messageId, q };
			break;
		}
	}
	return {
		to: "/c/$conversationId",
		params: { conversationId },
		search,
	} as const;
}
