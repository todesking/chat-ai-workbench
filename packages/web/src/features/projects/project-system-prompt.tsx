import type { Dispatch, SetStateAction } from "react";
import { toast } from "sonner";
import { updateProject } from "../../api/mutations.ts";
import type { Project, ProjectPatch } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { Field } from "../../components/common/field.tsx";
import { SaveButton } from "../../components/common/save-button.tsx";
import { useUnsavedChanges } from "../../components/common/unsaved-changes.tsx";
import { MarkdownTextarea } from "../../components/markdown/markdown-textarea.tsx";
import { normalizeLineBreaks } from "../../lib/line-breaks.ts";

// Blank instructions are saved as none.
function toInstructions(text: string): string | null {
	return text.trim() === "" ? null : text;
}

// Null until edited: the text then follows the fetched project.
export type InstructionsDraft = string | null;

export function ProjectSystemPrompt({
	project,
	draft,
	setDraft,
}: {
	project: Project;
	draft: InstructionsDraft;
	setDraft: Dispatch<SetStateAction<InstructionsDraft>>;
}) {
	const saved = normalizeLineBreaks(project.instructions ?? "");
	const save = useAppMutation({
		...updateProject,
		failureTitle: ({
			name,
		}: {
			id: string;
			name: string;
			patch: ProjectPatch;
		}) => `Could not save the instructions of the project "${name}"`,
		// Not a callback of `mutate`, which would not be called once the project's
		// move to the trash has unmounted this.
		onSuccess: (_project, { patch }) => {
			toast.success("Saved");
			// Edits made while saving stay unsaved.
			setDraft((current) =>
				current !== null && toInstructions(current) === patch.instructions
					? null
					: current,
			);
		},
	});
	const unsaved =
		draft !== null &&
		(save.isPending || toInstructions(draft) !== toInstructions(saved));
	useUnsavedChanges({
		unsaved,
		saving: save.isPending,
		target: "the instructions",
		onDiscard: () => setDraft(null),
	});

	const submit = () => {
		if (!unsaved || save.isPending) return;
		save.mutate({
			id: project.id,
			name: project.name,
			patch: { instructions: toInstructions(draft) },
		});
	};

	return (
		<form
			className="flex flex-col gap-3 pt-2"
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
		>
			<Field
				label="Instructions"
				hint="Added to the system prompt of every reply in the project, including existing conversations."
			>
				{(control) => (
					<MarkdownTextarea
						{...control}
						className="max-h-96 min-h-48"
						value={draft ?? saved}
						onChange={({ target: { value } }) =>
							// Put back to the saved text, it follows the project again,
							// except while saving, when that text is about to change.
							setDraft(value === saved && !save.isPending ? null : value)
						}
					/>
				)}
			</Field>
			<div className="flex items-center gap-3">
				<SaveButton saving={save.isPending} disabled={!unsaved} />
				{unsaved && (
					<p className="text-xs text-muted-foreground">Unsaved changes</p>
				)}
			</div>
		</form>
	);
}
