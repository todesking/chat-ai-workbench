import type { ReactNode } from "react";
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
	failureTitle,
	onConfirm,
	onOpenChange,
}: {
	title: string;
	description: ReactNode;
	confirmLabel: string;
	// See `useSubmit`.
	failureTitle: string | null;
	onConfirm: () => Promise<unknown>;
	onOpenChange: (open: boolean) => void;
}) {
	const { submit, pending, error } = useSubmit(onConfirm, {
		failureTitle,
		onClose: () => onOpenChange(false),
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
