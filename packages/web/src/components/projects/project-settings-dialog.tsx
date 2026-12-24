import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiCall, client, errorMessage } from "../../lib/api.ts";
import type { Project } from "../../lib/api-types.ts";
import { presetsQuery, queryKeys } from "../../lib/queries.ts";
import { Field, TextField } from "../common/field.tsx";
import { SelectField } from "../common/select-field.tsx";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import { Textarea } from "../ui/textarea.tsx";

// An open dialog editing a project's name, preset and instructions; render
// it only while it should be shown.
export function ProjectSettingsDialog({
	project,
	onOpenChange,
}: {
	project: Project;
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const presets = useQuery(presetsQuery);
	const [name, setName] = useState(project.name);
	const [preset, setPreset] = useState(project.presetId);
	const [instructions, setInstructions] = useState(project.instructions ?? "");
	const [submitted, setSubmitted] = useState(false);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

	const nameError = submitted && name.trim() === "" ? "Required" : undefined;
	const presetMissing =
		preset !== null &&
		presets.data !== undefined &&
		!presets.data.some((p) => p.id === preset);

	const submit = async () => {
		setSubmitted(true);
		if (name.trim() === "") return;
		setSaving(true);
		setSaveError(null);
		try {
			const updated = await apiCall(
				client.api.projects[":id"].$patch({
					param: { id: project.id },
					json: {
						name: name.trim(),
						presetId: preset,
						instructions: instructions.trim() === "" ? null : instructions,
					},
				}),
			);
			queryClient.setQueryData(queryKeys.project(project.id), updated);
			void queryClient.invalidateQueries({ queryKey: queryKeys.projectList });
			onOpenChange(false);
		} catch (error) {
			setSaveError(errorMessage(error));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-11/12 flex-col sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Project settings</DialogTitle>
					<DialogDescription>
						The preset of new chats in the project, and instructions added to
						the system prompt of its conversations.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex min-h-0 flex-1 flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-1">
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
					</div>
					<DialogFooter className="items-center">
						{saveError !== null && (
							<p role="alert" className="mr-auto text-xs text-destructive">
								{saveError}
							</p>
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
			</DialogContent>
		</Dialog>
	);
}
