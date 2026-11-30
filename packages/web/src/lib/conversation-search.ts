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
