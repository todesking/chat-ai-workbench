import type { GenerationSettings, JsonObject, Preset } from "@caw/shared";
import { useState } from "react";
import {
	DialogForm,
	DialogFrame,
} from "../../components/common/form-dialog.tsx";
import {
	GenerationSettingsEditor,
	useSettingsDraft,
} from "./generation-settings-editor.tsx";
import { type FieldErrors, shownErrors } from "./settings-fields.ts";
import { settingsPatch } from "./settings-patch.ts";

export type SettingsDialogProps = {
	title: string;
	description: string;
	submitLabel: string;
	// The settings the editor starts from; undefined while loading.
	initial: GenerationSettings | undefined;
	// What the changes are computed against; undefined while loading.
	base: GenerationSettings | undefined;
	presets?: readonly Preset[];
	// Shown instead of the editor while there is no `initial`.
	error?: string | null;
	// Receives the changes from `base` as a JSON Merge Patch.
	onSubmit: (patch: JsonObject) => unknown;
	// See `useSubmit`.
	failureTitle: string | null;
	onOpenChange: (open: boolean) => void;
};

function Body({
	initial,
	base,
	presets,
	submitLabel,
	onSubmit,
	failureTitle,
	onOpenChange,
}: Omit<SettingsDialogProps, "title" | "description" | "error" | "initial"> & {
	initial: GenerationSettings;
}) {
	const { form, setForm, result, changed } = useSettingsDraft(initial);
	// Kept from the same time as `initial`, so that a change of the settings
	// while the editor is open is not taken as an edit.
	const [openedBase] = useState(base);
	const [submitted, setSubmitted] = useState(false);
	const patch =
		result.ok && openedBase !== undefined
			? settingsPatch(openedBase, result.settings)
			: undefined;
	const allErrors: FieldErrors = !result.ok
		? result.errors
		: patch !== undefined && !patch.ok
			? patch.errors
			: {};
	const errors = shownErrors(allErrors, submitted);

	const submit = async () => {
		setSubmitted(true);
		if (patch === undefined || !patch.ok) return false;
		await onSubmit(patch.patch);
	};

	return (
		<DialogForm
			size="large"
			submitLabel={submitLabel}
			submitDisabled={openedBase === undefined}
			invalid={Object.keys(errors).length > 0}
			failureTitle={failureTitle}
			unsaved={changed}
			target="the generation settings"
			onSubmit={submit}
			onOpenChange={onOpenChange}
		>
			<GenerationSettingsEditor
				form={form}
				errors={errors}
				onChange={setForm}
				presets={presets}
			/>
		</DialogForm>
	);
}

// An open dialog with the generation settings editor; render it only while
// it should be shown.
export function GenerationSettingsDialog(props: SettingsDialogProps) {
	const { title, description, initial, error, onOpenChange } = props;
	return (
		<DialogFrame
			size="large"
			title={title}
			description={description}
			onOpenChange={onOpenChange}
		>
			{initial !== undefined ? (
				<Body {...props} initial={initial} />
			) : error != null ? (
				<p className="pb-4 text-sm text-destructive">{error}</p>
			) : (
				<p className="pb-4 text-sm text-muted-foreground">
					Loading the settings…
				</p>
			)}
		</DialogFrame>
	);
}
