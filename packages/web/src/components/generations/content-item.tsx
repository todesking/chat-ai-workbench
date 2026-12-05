import type { ReactNode } from "react";

export function ContentItem({
	heading,
	nested = false,
	children,
}: {
	heading?: string;
	nested?: boolean;
	children: ReactNode;
}) {
	const Heading = nested ? "h4" : "h3";
	const content = (
		<>
			{heading !== undefined && (
				<Heading className="text-xs font-semibold text-muted-foreground">
					{heading}
				</Heading>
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
