import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { updateProject } from "../../api/mutations.ts";
import { presetsQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { TextField } from "../../components/common/field.tsx";
import { FormDialog } from "../../components/common/form-dialog.tsx";
import { SelectField } from "../../components/common/select-field.tsx";

// An open dialog editing a project's name and preset; render it only while
// it should be shown.
export function ProjectSettingsDialog({
	project,
	onOpenChange,
}: {
	project: Project;
	onOpenChange: (open: boolean) => void;
}) {
	const update = useAppMutation({
		...updateProject,
		// The dialog tells of errors.
		failureTitle: null,
	});
	const presets = useQuery(presetsQuery);
	// Kept, as the project may change while the dialog is open.
	const [opened] = useState(project);
	const [name, setName] = useState(opened.name);
	const [preset, setPreset] = useState(opened.presetId);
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
			},
		});
	};

	return (
		<FormDialog
			title="Project settings"
			description="The name of the project, and the preset of new chats in it."
			submitLabel="Save"
			failureTitle={`Could not save the settings of the project "${project.name}"`}
			unsaved={name !== opened.name || preset !== opened.presetId}
			target="the project settings"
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
		</FormDialog>
	);
}
