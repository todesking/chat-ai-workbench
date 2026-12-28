import { useState } from "react";
import { TextField } from "./field.tsx";
import { FormDialog } from "./form-dialog.tsx";

// An open dialog editing the name of something; render it only while it
// should be shown. `onSave` gets the trimmed name.
export function RenameDialog({
	title,
	description,
	label,
	target,
	currentName,
	maxLength,
	failureTitle,
	onSave,
	onOpenChange,
}: {
	title: string;
	description: string;
	// The field's.
	label: string;
	// See `FormDialog`.
	target: string;
	// Empty for something without a name yet.
	currentName: string;
	maxLength?: number;
	// See `useSubmit`; with the current name.
	failureTitle: string;
	onSave: (name: string) => Promise<unknown>;
	onOpenChange: (open: boolean) => void;
}) {
	const [name, setName] = useState(currentName);
	const [submitted, setSubmitted] = useState(false);
	const trimmed = name.trim();

	return (
		<FormDialog
			title={title}
			description={description}
			submitLabel="Save"
			failureTitle={failureTitle}
			submitDisabled={trimmed === currentName}
			unsaved={name !== currentName && trimmed !== currentName}
			target={target}
			onSubmit={async () => {
				setSubmitted(true);
				if (trimmed === "") return false;
				await onSave(trimmed);
			}}
			onOpenChange={onOpenChange}
		>
			{/* The dialog focuses it and selects its text once, on opening:
			    `autoFocus` would leave the text unselected. */}
			<TextField
				label={label}
				error={submitted && trimmed === "" ? "Required" : undefined}
				maxLength={maxLength}
				value={name}
				onChange={setName}
			/>
		</FormDialog>
	);
}
