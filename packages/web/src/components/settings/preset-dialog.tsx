import type {
	GenerationSettings,
	Preset,
	PresetSettings,
} from "@caw/core/settings";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { apiCall, client, errorMessage } from "../../lib/api.ts";
import { refreshConfigStatusOn } from "../../lib/query.ts";
import type { FieldErrors } from "../../lib/settings-form.ts";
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
import { Field, invalidProps } from "./field.tsx";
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

function Body({
	existing,
	initial,
	onSaved,
	onOpenChange,
}: {
	existing: Preset | undefined;
	initial: GenerationSettings;
	onSaved: () => void;
	onOpenChange: (open: boolean) => void;
}) {
	const nameId = useId();
	const [name, setName] = useState(existing?.name ?? "");
	const { form, setForm, result } = useSettingsDraft(initial);
	const [submitted, setSubmitted] = useState(false);
	const queryClient = useQueryClient();
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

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
		if (!result.ok || nameError !== undefined) return;
		setSaving(true);
		setSaveError(null);
		try {
			await savePreset(existing, name.trim(), presetSettings(result.settings));
			onSaved();
			onOpenChange(false);
		} catch (error) {
			refreshConfigStatusOn(queryClient, error);
			setSaveError(errorMessage(error));
		} finally {
			setSaving(false);
		}
	};

	return (
		<form
			className="flex min-h-0 flex-1 flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-1">
				<Field id={nameId} label="Name" error={shownNameError}>
					<Input
						id={nameId}
						autoComplete="off"
						value={name}
						onChange={(event) => setName(event.target.value)}
						{...invalidProps(nameId, shownNameError)}
					/>
				</Field>
				<GenerationSettingsEditor
					form={form}
					errors={errors}
					onChange={setForm}
				/>
			</div>
			<DialogFooter className="mb-0 items-center">
				{saveError !== null ? (
					<p role="alert" className="mr-auto text-xs text-destructive">
						{saveError}
					</p>
				) : (
					hasErrors && (
						<p className="mr-auto text-xs text-destructive">
							Fix the highlighted fields first.
						</p>
					)
				)}
				<Button
					type="button"
					variant="outline"
					onClick={() => onOpenChange(false)}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={saving}>
					Save
				</Button>
			</DialogFooter>
		</form>
	);
}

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
	const initial: GenerationSettings = existing?.settings ?? {
		provider: defaultProvider,
		model: "",
	};
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-11/12 flex-col pb-0 sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>
						{existing === undefined ? "Add preset" : `Edit ${existing.name}`}
					</DialogTitle>
					<DialogDescription>
						A named set of generation settings to start conversations from.
					</DialogDescription>
				</DialogHeader>
				<Body
					existing={existing}
					initial={initial}
					onSaved={onSaved}
					onOpenChange={onOpenChange}
				/>
			</DialogContent>
		</Dialog>
	);
}
