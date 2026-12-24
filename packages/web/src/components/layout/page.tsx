import { cn } from "cn";
import type { ReactNode } from "react";
import { useDocumentTitle } from "./use-document-title.ts";

export function Page({
	title,
	description,
	actions,
	wide = false,
	children,
}: {
	title: string;
	description?: ReactNode;
	actions?: ReactNode;
	// For tables that need more room than forms.
	wide?: boolean;
	children?: ReactNode;
}) {
	useDocumentTitle(title);
	return (
		<div
			className={cn(
				"mx-auto flex w-full flex-col gap-4 p-6",
				wide ? "max-w-screen-2xl" : "max-w-3xl",
			)}
		>
			{/* The actions go below the title where they would leave it less than
			    its basis. */}
			<div className="flex flex-wrap items-start gap-x-4 gap-y-3">
				<div className="flex grow basis-40 flex-col gap-1 wrap-anywhere">
					<h1 className="text-xl font-semibold">{title}</h1>
					{description !== undefined && (
						<p className="text-sm text-muted-foreground">{description}</p>
					)}
				</div>
				{actions}
			</div>
			{children}
		</div>
	);
}

export function Placeholder({ children }: { children: ReactNode }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}

export function Section({
	title,
	description,
	children,
}: {
	title: string;
	description?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			aria-label={title}
			className="flex flex-col gap-3 rounded-lg border border-border p-4"
		>
			<div className="flex flex-col gap-1">
				<h2 className="text-sm font-semibold">{title}</h2>
				{description !== undefined && (
					<p className="text-xs text-muted-foreground">{description}</p>
				)}
			</div>
			{children}
		</section>
	);
}
