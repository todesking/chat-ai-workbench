import type { ReactNode } from "react";
import type { TokenEstimate } from "../../lib/api-types.ts";
import { TokenCount, WithTokens } from "../common/token-count.tsx";

// `tokens`: the estimated tokens of the item, shown beside its heading.
export function ContentItem({
	heading,
	nested = false,
	tokens,
	children,
}: {
	heading?: string;
	nested?: boolean;
	tokens?: TokenEstimate | null;
	children: ReactNode;
}) {
	const Heading = nested ? "h4" : "h3";
	const content = (
		<>
			{heading === undefined ? (
				<TokenCount estimate={tokens} />
			) : (
				<WithTokens estimate={tokens}>
					<Heading className="text-xs font-semibold text-muted-foreground">
						{heading}
					</Heading>
				</WithTokens>
			)}
			{children}
		</>
	);
	if (nested) return <div className="flex flex-col gap-1">{content}</div>;
	return (
		<li className="flex flex-col gap-1 rounded-md border border-border p-3">
			{content}
		</li>
	);
}

export function PlainText({ text }: { text: string }) {
	return (
		<div className="text-sm break-words whitespace-pre-wrap">
			{text === "" ? (
				<span className="text-muted-foreground">(no text)</span>
			) : (
				text
			)}
		</div>
	);
}
