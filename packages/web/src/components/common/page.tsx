import { cn } from "cn";
import type { ReactNode } from "react";
import { useDocumentTitle } from "./use-document-title.ts";

export function Page({
	title,
	icon,
	description,
	actions,
	wide = false,
	children,
}: {
	title: string;
	// Shown before the title, on its first line.
	icon?: ReactNode;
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
			{/* Wide actions take a row of their own with `basis-full` and a
			    container query on this row's width. */}
			<div className="@container flex flex-wrap items-start gap-x-4 gap-y-3">
				<div className="flex flex-1 flex-col gap-1 wrap-anywhere">
					<div className="flex gap-2 text-xl font-semibold">
						{icon !== undefined && (
							<span className="flex h-lh shrink-0 items-center">{icon}</span>
						)}
						<h1 className="min-w-0 flex-1">{title}</h1>
					</div>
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
