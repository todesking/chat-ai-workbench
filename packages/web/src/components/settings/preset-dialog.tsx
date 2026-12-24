import type { GenerationSettings, Preset, PresetSettings } from "@caw/shared";
import { useState } from "react";
import { apiCall, client } from "../../lib/api.ts";
import type { FieldErrors } from "../../lib/settings-form.ts";
import { TextField } from "../common/field.tsx";
import { FormDialog } from "../common/form-dialog.tsx";
import {
	GenerationSettingsEditor,
	useSettingsDraft,
} from "./generation-settings-editor.tsx";

function presetSettings({
	presetId: _,
	...settings
}: GenerationSettings): PresetSettings {
	return settings;
}

async function savePreset(
	existing: Preset | undefined,
	name: string,
	settings: PresetSettings,
) {
	if (existing === undefined) {
		return apiCall(client.api.presets.$post({ json: { name, settings } }));
	}
	return apiCall(
		client.api.presets[":id"].$patch({
			param: { id: existing.id },
			json: { name, settings },
		}),
	);
}

const REQUIRED = "Required";

// An open dialog creating a preset or editing `existing`; render it only
// while it should be shown.
export function PresetDialog({
	existing,
	defaultProvider,
	onSaved,
	onOpenChange,
}: {
	existing: Preset | undefined;
	// The provider a new preset starts with.
	defaultProvider: string;
	onSaved: () => void;
	onOpenChange: (open: boolean) => void;
}) {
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
		await savePreset(existing, name.trim(), presetSettings(result.settings));
		onSaved();
	};

	return (
		<FormDialog
			size="large"
			title={existing === undefined ? "Add preset" : `Edit ${existing.name}`}
			description="A named set of generation settings to start conversations from."
			submitLabel="Save"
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
