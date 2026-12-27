import type { ReactNode } from "react";
import { useMounted } from "../../lib/use-mounted.ts";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import { useSubmit } from "./use-submit.ts";

// An open confirmation dialog; render it only while it should be shown.
export function ConfirmDialog({
	title,
	description,
	confirmLabel,
	onConfirm,
	onOpenChange,
}: {
	title: string;
	description: ReactNode;
	confirmLabel: string;
	onConfirm: () => Promise<unknown>;
	onOpenChange: (open: boolean) => void;
}) {
	const mounted = useMounted();
	const { submit, pending, error } = useSubmit(async () => {
		await onConfirm();
		// Once closed, it would close the one opened after it.
		if (mounted.current) onOpenChange(false);
	});

	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				{error !== null && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={pending}
						onClick={() => void submit()}
					>
						{confirmLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
