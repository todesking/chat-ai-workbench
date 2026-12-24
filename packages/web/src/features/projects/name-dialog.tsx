import { useState } from "react";
import { TextField } from "../../components/common/field.tsx";
import { FormDialog } from "../../components/common/form-dialog.tsx";

// An open dialog creating something from its name alone; render it only while
// it should be shown. `onCreate` gets the trimmed name.
export function NameDialog({
	title,
	description,
	maxLength,
	onCreate,
	onOpenChange,
}: {
	title: string;
	description: string;
	maxLength: number;
	onCreate: (name: string) => Promise<unknown>;
	onOpenChange: (open: boolean) => void;
}) {
	const [name, setName] = useState("");
	const [submitted, setSubmitted] = useState(false);
	const trimmed = name.trim();

	return (
		<FormDialog
			title={title}
			description={description}
			submitLabel="Create"
			onSubmit={async () => {
				setSubmitted(true);
				if (trimmed === "") return false;
				await onCreate(trimmed);
			}}
			onOpenChange={onOpenChange}
		>
			<TextField
				label="Name"
				error={submitted && trimmed === "" ? "Required" : undefined}
				autoFocus
				maxLength={maxLength}
				value={name}
				onChange={setName}
			/>
		</FormDialog>
	);
}
