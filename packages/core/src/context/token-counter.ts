// Counts tokens with a generic tokenizer (o200k_base), as a measure of size
// for the estimates of `tokens.ts`. Loaded on first use: the tokenizer's
// tables are slow to import, so the server does not load them at startup.

export type CountTokens = (text: string) => number;

const NO_SPECIAL_TOKENS = new Set<string>();

let loading: Promise<CountTokens> | undefined;

export function loadTokenCounter(): Promise<CountTokens> {
	loading ??= import("gpt-tokenizer/encoding/o200k_base").then(
		({ countTokens }) =>
			// Special token strings such as `<|endoftext|>` in the text are
			// counted as ordinary text instead of throwing.
			(text: string) =>
				text.length === 0
					? 0
					: countTokens(text, { disallowedSpecial: NO_SPECIAL_TOKENS }),
	);
	loading.catch(() => {
		loading = undefined;
	});
	return loading;
}
