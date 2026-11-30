// `m` focuses a branch of the main thread, `aside` a branch of an aside shown
// in the aside pane.
export type ConversationSearch = { m?: string; aside?: string };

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
	return {
		...(m === undefined ? {} : { m }),
		...(aside === undefined ? {} : { aside }),
	};
}

// The search with `aside` replaced (dropped when undefined), keeping `m`.
export function withAside(
	search: Record<string, unknown>,
	aside: string | undefined,
): ConversationSearch {
	const { m } = validateConversationSearch(search);
	return validateConversationSearch({ m, aside });
}

// The search without `m`, keeping `aside`.
export function withoutFocus(
	search: Record<string, unknown>,
): ConversationSearch {
	const { aside } = validateConversationSearch(search);
	return validateConversationSearch({ aside });
}
