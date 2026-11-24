import type { ReactNode } from "react";

export function Page({
	title,
	children,
}: {
	title: string;
	children?: ReactNode;
}) {
	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
			<h1 className="text-xl font-semibold">{title}</h1>
			{children}
		</div>
	);
}

export function Placeholder({ children }: { children: ReactNode }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}
