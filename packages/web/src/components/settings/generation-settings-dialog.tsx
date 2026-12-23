import type { GenerationSettings, JsonObject, Preset } from "@caw/core/shared";
import { useState } from "react";
import { type FieldErrors, settingsPatch } from "../../lib/settings-form.ts";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import {
	GenerationSettingsEditor,
	useSettingsDraft,
} from "./generation-settings-editor.tsx";

export type SettingsDialogProps = {
	title: string;
	description: string;
	submitLabel: string;
	// The settings the editor starts from; undefined while loading.
	initial: GenerationSettings | undefined;
	// What the changes are computed against; undefined while loading.
	base: GenerationSettings | undefined;
	presets?: readonly Preset[];
	// Shown instead of the editor when the settings cannot be loaded.
	error?: string | null;
	// Receives the changes from `base` as a JSON Merge Patch.
	onSubmit: (patch: JsonObject) => unknown;
	onOpenChange: (open: boolean) => void;
};

function Body({
	initial,
	base,
	presets,
	submitLabel,
	onSubmit,
	onOpenChange,
}: Omit<SettingsDialogProps, "title" | "description" | "error" | "initial"> & {
	initial: GenerationSettings;
}) {
	const { form, setForm, result } = useSettingsDraft(initial);
	// Kept from the same time as `initial`, so that a change of the settings
	// while the editor is open is not taken as an edit.
	const [openedBase] = useState(base);
	const [submitting, setSubmitting] = useState(false);
	const patch =
		result.ok && openedBase !== undefined
			? settingsPatch(openedBase, result.settings)
			: undefined;
	const errors: FieldErrors = !result.ok
		? result.errors
		: patch !== undefined && !patch.ok
			? patch.errors
			: {};
	const canSubmit = patch?.ok === true && !submitting;

	const submit = async () => {
		if (patch === undefined || !patch.ok) return;
		setSubmitting(true);
		try {
			await onSubmit(patch.patch);
			onOpenChange(false);
		} catch {
			// The caller shows the error.
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<form
			className="flex min-h-0 flex-1 flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void submit();
			}}
		>
			<div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 py-1">
				<GenerationSettingsEditor
					form={form}
					errors={errors}
					onChange={setForm}
					presets={presets}
				/>
			</div>
			<DialogFooter className="mb-0 items-center">
				{Object.keys(errors).length > 0 && (
					<p className="mr-auto text-xs text-destructive">
						Fix the highlighted fields first.
					</p>
				)}
				<Button
					type="button"
					variant="outline"
					onClick={() => onOpenChange(false)}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={!canSubmit}>
					{submitLabel}
				</Button>
			</DialogFooter>
		</form>
	);
}

// An open dialog with the generation settings editor; render it only while
// it should be shown.
export function GenerationSettingsDialog(props: SettingsDialogProps) {
	const { title, description, initial, error, onOpenChange } = props;
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-11/12 flex-col pb-0 sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				{error != null ? (
					<p className="pb-4 text-sm text-destructive">{error}</p>
				) : initial === undefined ? (
					<p className="pb-4 text-sm text-muted-foreground">
						Loading the settings...
					</p>
				) : (
					<Body {...props} initial={initial} />
				)}
			</DialogContent>
		</Dialog>
	);
}
