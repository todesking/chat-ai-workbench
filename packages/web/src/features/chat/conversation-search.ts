import { searchQueryParam } from "../../lib/search-query-param.ts";

// `m` focuses a branch of the main thread, `aside` a branch of an aside shown
// in the aside pane. `hit` (a message to scroll to) and `q` (the terms to
// highlight) come from the search page.
export type ConversationSearch = {
	m?: string;
	aside?: string;
	hit?: string;
	q?: string;
};

function messageId(value: unknown): string | undefined {
	if (typeof value === "string" && value !== "") return value;
	if (typeof value === "number") return String(value);
	return undefined;
}

export function validateConversationSearch(
	search: Record<string, unknown>,
): ConversationSearch {
	const m = messageId(search.m);
	const aside = messageId(search.aside);
	const hit = messageId(search.hit);
	const q = searchQueryParam(search.q);
	return {
		...(m === undefined ? {} : { m }),
		...(aside === undefined ? {} : { aside }),
		...(hit === undefined ? {} : { hit }),
		...(q === undefined ? {} : { q }),
	};
}

// The search with `aside` replaced (dropped when undefined), keeping the rest.
export function withAside(
	search: Record<string, unknown>,
	aside: string | undefined,
): ConversationSearch {
	return validateConversationSearch({
		...validateConversationSearch(search),
		aside,
	});
}

// The search without `m`, keeping the rest.
export function withoutFocus(
	search: Record<string, unknown>,
): ConversationSearch {
	const { m: _, ...rest } = validateConversationSearch(search);
	return rest;
}

// The search without `hit` and `q` (the search page's), keeping the rest.
export function withoutSearchHit(
	search: Record<string, unknown>,
): ConversationSearch {
	const { hit: _, q: __, ...rest } = validateConversationSearch(search);
	return rest;
}
