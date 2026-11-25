import type { ReactNode } from "react";

export function ContentItem({
	heading,
	children,
}: {
	heading?: string;
	children: ReactNode;
}) {
	return (
		<li className="flex flex-col gap-1 rounded-md border border-border p-3">
			{heading !== undefined && (
				<h3 className="text-xs font-semibold text-muted-foreground">
					{heading}
				</h3>
			)}
			{children}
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
