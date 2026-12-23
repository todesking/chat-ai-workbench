import { useId, useState } from "react";
import { Field } from "../settings/field.tsx";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import { Input } from "../ui/input.tsx";

// An open dialog editing a conversation's title; render it only while it
// should be shown. `onSave` gets the trimmed title.
export function RenameConversationDialog({
	currentTitle,
	saving,
	onSave,
	onOpenChange,
}: {
	// Empty for a conversation without a title.
	currentTitle: string;
	saving: boolean;
	onSave: (title: string) => void;
	onOpenChange: (open: boolean) => void;
}) {
	const inputId = useId();
	const [title, setTitle] = useState(currentTitle);
	const trimmed = title.trim();
	const canSave = trimmed !== "" && trimmed !== currentTitle;

	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Rename conversation</DialogTitle>
					<DialogDescription>
						Set the title of this conversation.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (canSave && !saving) onSave(trimmed);
					}}
				>
					<Field id={inputId} label="Title" error={undefined}>
						{/* The dialog focuses it and selects its text once, on opening:
						    `autoFocus` would leave the text unselected. */}
						<Input
							id={inputId}
							autoComplete="off"
							value={title}
							onChange={(event) => setTitle(event.target.value)}
						/>
					</Field>
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => onOpenChange(false)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={!canSave || saving}>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
