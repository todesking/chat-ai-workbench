import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import { refreshConfigStatusOn } from "../../lib/query.ts";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";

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
	const queryClient = useQueryClient();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const confirm = async () => {
		setPending(true);
		setError(null);
		try {
			await onConfirm();
			onOpenChange(false);
		} catch (caught) {
			refreshConfigStatusOn(queryClient, caught);
			setError(errorMessage(caught));
		} finally {
			setPending(false);
		}
	};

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
						onClick={() => void confirm()}
					>
						{confirmLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
