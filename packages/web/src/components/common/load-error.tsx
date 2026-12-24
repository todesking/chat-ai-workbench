import { cn } from "cn";
import { TriangleAlert } from "lucide-react";
import type { ApiError } from "../../api/client.ts";

// A failed load, shown in place of what was never loaded or next to what
// still is; nothing without an error.
export function LoadError({
	message,
	error,
	className,
}: {
	message: string;
	error: ApiError | null;
	className?: string;
}) {
	if (error === null) return null;
	return (
		<p className={cn("text-sm text-destructive", className)}>
			{message}: {error.message}
		</p>
	);
}

// Shown above content that stays although fetching it again failed. Keep it at
// a fixed place in the tree (it renders nothing without an error), so that the
// inputs below it are not mounted again when it comes and goes.
export function RefetchNotice({
	name,
	error,
	className,
}: {
	name: string;
	error: ApiError | null;
	className?: string;
}) {
	if (error === null) return null;
	return (
		<div
			role="alert"
			className={cn(
				"flex shrink-0 gap-2 rounded-md border border-warning bg-warning/10 px-3 py-2 text-sm",
				className,
			)}
		>
			<TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
			<p className="min-w-0 wrap-anywhere">
				{error.status === 404
					? `This ${name} no longer exists.`
					: `Could not get the latest version of this ${name}: ${error.message}`}
			</p>
		</div>
	);
}
