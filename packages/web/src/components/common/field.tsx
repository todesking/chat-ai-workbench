import type { ReactNode } from "react";

// A labelled form control with its error, or else its hint.
export function Field({
	id,
	label,
	error,
	hint,
	children,
}: {
	id: string;
	label: string;
	error: string | undefined;
	hint?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<label htmlFor={id} className="text-xs font-medium">
				{label}
			</label>
			{children}
			{error !== undefined ? (
				<p id={`${id}-error`} className="text-xs text-destructive">
					{error}
				</p>
			) : (
				hint !== undefined && (
					<p className="text-xs text-muted-foreground">{hint}</p>
				)
			)}
		</div>
	);
}

export function invalidProps(id: string, error: string | undefined) {
	return error === undefined
		? {}
		: { "aria-invalid": true, "aria-describedby": `${id}-error` };
}
