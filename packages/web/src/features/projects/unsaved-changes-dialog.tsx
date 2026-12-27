import { useBlocker } from "@tanstack/react-router";
import { Button } from "../../components/ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../../components/ui/dialog.tsx";

// Asks before the page is left while `unsaved`; always render it beside the
// fields whose changes would be lost.
export function UnsavedChangesDialog({
	unsaved,
	target,
	onDiscard,
}: {
	unsaved: boolean;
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
	if (blocker.status !== "blocked") return null;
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
						Your changes to {target} have not been saved.
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={blocker.reset}>
						Keep editing
					</Button>
					<Button
						type="button"
						variant="destructive"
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
