import type { TokenEstimate } from "../../api/types.ts";

// The sum of the counted estimates; null when none is counted.
export function sumTokens(
	estimates: readonly (TokenEstimate | null | undefined)[],
): TokenEstimate | null {
	const counted = estimates.filter((estimate) => estimate != null);
	if (counted.length === 0) return null;
	return {
		tokens: counted.reduce((total, estimate) => total + estimate.tokens, 0),
		cachedTokens: counted.reduce(
			(total, estimate) => total + estimate.cachedTokens,
			0,
		),
	};
}

export type CacheMark =
	| { kind: "all" }
	| { kind: "some"; cachedTokens: number }
	| null;

export function cacheMark(estimate: TokenEstimate): CacheMark {
	if (estimate.cachedTokens <= 0) return null;
	if (estimate.cachedTokens >= estimate.tokens) return { kind: "all" };
	return { kind: "some", cachedTokens: estimate.cachedTokens };
}

export function tokenCount(value: number, noun = "token"): string {
	return `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
}

// e.g. "1,234 tokens", "12 tokens · cached", "1,234 tokens · 200 cached".
export function formatTokenEstimate(estimate: TokenEstimate): string {
	const text = tokenCount(estimate.tokens);
	const mark = cacheMark(estimate);
	if (mark === null) return text;
	if (mark.kind === "all") return `${text} · cached`;
	return `${text} · ${mark.cachedTokens.toLocaleString()} cached`;
}
