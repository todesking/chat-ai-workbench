import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { updateProject } from "../../api/mutations.ts";
import { presetsQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { Field, TextField } from "../../components/common/field.tsx";
import { FormDialog } from "../../components/common/form-dialog.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";

// An open dialog editing a project's name, preset and instructions; render
// it only while it should be shown.
export function ProjectSettingsDialog({
	project,
	onOpenChange,
}: {
	project: Project;
	onOpenChange: (open: boolean) => void;
}) {
	const update = useMutation({
		...updateProject,
		// Errors are shown in the dialog.
		meta: { suppressErrorToast: true },
	});
	const presets = useQuery(presetsQuery);
	const [name, setName] = useState(project.name);
	const [preset, setPreset] = useState(project.presetId);
	const [instructions, setInstructions] = useState(project.instructions ?? "");
	const [submitted, setSubmitted] = useState(false);

	const nameError = submitted && name.trim() === "" ? "Required" : undefined;
	const presetMissing =
		preset !== null &&
		presets.data !== undefined &&
		!presets.data.some((p) => p.id === preset);

	const submit = async () => {
		setSubmitted(true);
		if (name.trim() === "") return false;
		await update.mutateAsync({
			id: project.id,
			patch: {
				name: name.trim(),
				presetId: preset,
				instructions: instructions.trim() === "" ? null : instructions,
			},
		});
	};

	return (
		<FormDialog
			size="large"
			title="Project settings"
			description="The preset of new chats in the project, and instructions added to the system prompt of its conversations."
			submitLabel="Save"
			onSubmit={submit}
			onOpenChange={onOpenChange}
		>
			<TextField
				label="Name"
				error={nameError}
				maxLength={PROJECT_NAME_MAX_LENGTH}
				value={name}
				onChange={setName}
			/>
			<SelectField
				label="Preset"
				error={presetMissing ? "This preset does not exist" : undefined}
				hint="The settings new chats in the project start from."
				emptyLabel="Default preset"
				options={[
					...(presets.data ?? []).map((p) => ({
						value: p.id,
						label: p.name,
					})),
					...(presetMissing
						? [{ value: preset, label: "Deleted preset" }]
						: []),
				]}
				value={preset}
				onChange={setPreset}
			/>
			<Field
				label="Instructions"
				hint="Added to the system prompt of every reply in the project, including existing conversations."
			>
				{(control) => (
					<Textarea
						{...control}
						className="max-h-96 min-h-32"
						value={instructions}
						onChange={(event) => setInstructions(event.target.value)}
					/>
				)}
			</Field>
		</FormDialog>
	);
}
