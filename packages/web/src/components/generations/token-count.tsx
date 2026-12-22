import type { ReactNode } from "react";
import type { TokenEstimate } from "../../lib/api-types.ts";
import { formatTokenEstimate } from "../../lib/token-estimates.ts";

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
// heads; the heading alone when that is not counted.
export function WithTokens({
	estimate,
	children,
}: {
	estimate: TokenEstimate | null | undefined;
	children: ReactNode;
}) {
	if (estimate == null) return children;
	return (
		<div className="flex flex-wrap items-baseline gap-x-2">
			{children}
			<TokenCount estimate={estimate} />
		</div>
	);
}
