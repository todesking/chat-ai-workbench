import { useBlocker } from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../../components/ui/dialog.tsx";

// Asks before the page is left while `unsaved`, and leaves it once that is over;
// always render it beside the fields whose changes would be lost.
export function UnsavedChangesDialog({
	unsaved,
	saving,
	target,
	onDiscard,
}: {
	unsaved: boolean;
	// The changes can no longer be discarded, unless saving them fails.
	saving: boolean;
	// What was changed, as in "this document".
	target: string;
	// For changes that outlive the fields.
	onDiscard?: () => void;
}) {
	const blocker = useBlocker({
		shouldBlockFn: () => unsaved,
		enableBeforeUnload: () => unsaved,
		withResolver: true,
	});
	const { proceed } = blocker;
	useEffect(() => {
		if (!unsaved) proceed?.();
	}, [unsaved, proceed]);
	if (blocker.status !== "blocked" || !unsaved) return null;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) blocker.reset();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Discard unsaved changes?</DialogTitle>
					<DialogDescription>
						Your changes to {target}{" "}
						{saving ? "are still being saved" : "have not been saved"}.
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={blocker.reset}>
						Keep editing
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={saving}
						onClick={() => {
							onDiscard?.();
							blocker.proceed();
						}}
					>
						Discard changes
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
