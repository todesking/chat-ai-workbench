import { cn } from "cn";

// Why a dialog's operation failed; nothing without an error.
export function SubmitError({
	error,
	className,
}: {
	error: string | null;
	className?: string;
}) {
	if (error === null) return null;
	return (
		<p role="alert" className={cn("text-sm text-destructive", className)}>
			{error}
		</p>
	);
}
