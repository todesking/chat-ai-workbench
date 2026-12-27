import type { GenerationSettings, Preset, PresetSettings } from "@caw/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { savePreset } from "../../api/mutations.ts";
import { TextField } from "../../components/common/field.tsx";
import { FormDialog } from "../../components/common/form-dialog.tsx";
import {
	GenerationSettingsEditor,
	useSettingsDraft,
} from "./generation-settings-editor.tsx";
import type { FieldErrors } from "./settings-form.ts";

function presetSettings({
	presetId: _,
	...settings
}: GenerationSettings): PresetSettings {
	return settings;
}

const REQUIRED = "Required";

// An open dialog creating a preset or editing `existing`; render it only
// while it should be shown.
export function PresetDialog({
	existing,
	defaultProvider,
	onOpenChange,
}: {
	existing: Preset | undefined;
	// The provider a new preset starts with.
	defaultProvider: string;
	onOpenChange: (open: boolean) => void;
}) {
	const save = useMutation({
		...savePreset,
		// The dialog tells of errors.
		meta: { suppressErrorToast: true },
	});
	const [name, setName] = useState(existing?.name ?? "");
	const { form, setForm, result } = useSettingsDraft(
		existing?.settings ?? { provider: defaultProvider, model: "" },
	);
	const [submitted, setSubmitted] = useState(false);

	const nameError = name.trim() === "" ? REQUIRED : undefined;
	const allErrors: FieldErrors = result.ok ? {} : result.errors;
	// A new preset starts out empty; "Required" waits for the first save.
	const errors = submitted
		? allErrors
		: Object.fromEntries(
				Object.entries(allErrors).filter(([, error]) => error !== REQUIRED),
			);
	const shownNameError = submitted ? nameError : undefined;
	const hasErrors =
		Object.keys(errors).length > 0 || shownNameError !== undefined;

	const submit = async () => {
		setSubmitted(true);
		if (!result.ok || nameError !== undefined) return false;
		await save.mutateAsync({
			id: existing?.id,
			name: name.trim(),
			settings: presetSettings(result.settings),
		});
	};

	return (
		<FormDialog
			size="large"
			title={existing === undefined ? "Add preset" : `Edit ${existing.name}`}
			description="A named set of generation settings to start conversations from."
			submitLabel="Save"
			failureTitle={
				existing === undefined
					? `Could not add the preset "${name.trim()}"`
					: `Could not save the preset "${existing.name}"`
			}
			invalid={hasErrors}
			onSubmit={submit}
			onOpenChange={onOpenChange}
		>
			<TextField
				label="Name"
				error={shownNameError}
				value={name}
				onChange={setName}
			/>
			<GenerationSettingsEditor
				form={form}
				errors={errors}
				onChange={setForm}
			/>
		</FormDialog>
	);
}
