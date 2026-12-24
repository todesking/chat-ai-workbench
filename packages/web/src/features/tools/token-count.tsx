import type { ReactNode } from "react";
import type { TokenEstimate } from "../../api/types.ts";
import { formatTokenEstimate } from "../generations/token-estimates.ts";

// An element's estimated tokens with its cache mark; nothing when the element
// is not counted.
export function TokenCount({
	estimate,
}: {
	estimate: TokenEstimate | null | undefined;
}) {
	if (estimate == null) return null;
	return (
		<span className="shrink-0 text-xs font-normal text-muted-foreground">
			{formatTokenEstimate(estimate)}
		</span>
	);
}

// A heading (or a line standing for one) followed by the tokens of what it
// heads, if that is counted. The heading is wrapped either way: when the tokens
// arrive later, a button in it must not be mounted again, which would drop its
// focus and a click in progress.
export function WithTokens({
	estimate,
	children,
}: {
	estimate: TokenEstimate | null | undefined;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center gap-x-2">
			{children}
			<TokenCount estimate={estimate} />
		</div>
	);
}
