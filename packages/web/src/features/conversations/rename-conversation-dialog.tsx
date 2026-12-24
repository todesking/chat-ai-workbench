import { useState } from "react";
import { TextField } from "../../components/common/field.tsx";
import { FormDialog } from "../../components/common/form-dialog.tsx";

// An open dialog editing a conversation's title; render it only while it
// should be shown. `onSave` gets the trimmed title, and shows its own errors.
export function RenameConversationDialog({
	currentTitle,
	onSave,
	onOpenChange,
}: {
	// Empty for a conversation without a title.
	currentTitle: string;
	onSave: (title: string) => Promise<unknown>;
	onOpenChange: (open: boolean) => void;
}) {
	const [title, setTitle] = useState(currentTitle);
	const trimmed = title.trim();

	return (
		<FormDialog
			title="Rename conversation"
			description="Set the title of this conversation."
			submitLabel="Save"
			submitDisabled={trimmed === "" || trimmed === currentTitle}
			showError={false}
			onSubmit={async () => {
				await onSave(trimmed);
			}}
			onOpenChange={onOpenChange}
		>
			{/* The dialog focuses it and selects its text once, on opening:
			    `autoFocus` would leave the text unselected. */}
			<TextField label="Title" value={title} onChange={setTitle} />
		</FormDialog>
	);
}
