import type { JsonObject } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage, toApiError } from "../../api/client.ts";
import { updateToolOptions } from "../../api/mutations.ts";
import { toolsQuery } from "../../api/queries.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { LoadError } from "../../components/common/load-error.tsx";
import { Page, Placeholder, Section } from "../../components/common/page.tsx";
import { SaveButton } from "../../components/common/save-button.tsx";
import { useUnsavedChanges } from "../../components/common/unsaved-changes.tsx";
import { Button } from "../../components/ui/button.tsx";
import { providerTypeLabels } from "./provider-form.ts";
import type { ToolInfo } from "./settings-form-view.ts";
import {
	compareWithSaved,
	optionIssueErrors,
	optionsDraft,
	readToolOptions,
	type ToolOptionErrors,
	type ToolOptionsDraft,
} from "./tool-options.ts";
import { ToolOptionsEditor } from "./tool-options-editor.tsx";

const NO_ERRORS: ToolOptionErrors = { fields: {} };

function ToolSettings({ tool: listed }: { tool: ToolInfo }) {
	// Read from the cache here too: at the end of a save, this may be rendered
	// before the page is, and comparing the draft with the options before the
	// save could take later edits for saved ones.
	const { data: tool = listed } = useQuery({
		...toolsQuery,
		enabled: false,
		select: (tools) => tools.find(({ name }) => name === listed.name),
	});
	// Null while not edited: the form follows the saved defaults.
	const [draft, setDraft] = useState<ToolOptionsDraft | null>(null);
	const [issues, setIssues] = useState<ToolOptionErrors | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const save = useAppMutation({
		...updateToolOptions,
		failureTitle: null,
		onMutate: () => {
			setIssues(null);
			setSaveError(null);
		},
		onSuccess: () => {
			toast.success("Saved");
		},
		onError: (error) => {
			const apiError = toApiError(error);
			const errors = apiError.hasCode("invalid_settings")
				? optionIssueErrors(apiError.details)
				: undefined;
			if (errors === undefined) setSaveError(errorMessage(error));
			else setIssues(errors);
		},
	});

	const send = (options: JsonObject) =>
		save.mutate(
			{ name: tool.name, options },
			{
				// Edits made while saving stay unsaved.
				onSuccess: () =>
					setDraft((current) =>
						JSON.stringify(current) === JSON.stringify(draft) ? null : current,
					),
			},
		);

	const shown = draft ?? optionsDraft(tool.defaults);
	const read = readToolOptions(shown);
	const errors = issues ?? (read.ok ? NO_ERRORS : read.errors);
	const hasDefaults = Object.keys(tool.defaults).length > 0;
	const compare = (draft: ToolOptionsDraft) =>
		compareWithSaved(draft, tool.defaults, tool.optionsSchema);
	const dirty = draft !== null && compare(draft) === "changed";
	// While saving, an edit back to the saved options is one too, as those are
	// about to change.
	const unsaved = dirty || (save.isPending && draft !== null);
	useUnsavedChanges({
		unsaved,
		saving: save.isPending,
		target: `the options of ${tool.name}`,
	});

	const submit = () => {
		if (dirty && read.ok && !save.isPending) send(read.value);
	};

	const edit = (next: ToolOptionsDraft) => {
		// Put back to the saved options, the form follows them again, except while
		// saving, when they are about to change.
		setDraft(!save.isPending && compare(next) === "same" ? null : next);
		setIssues(null);
		setSaveError(null);
	};

	return (
		<Section title={tool.name} description={tool.description}>
			{tool.providerTypes !== undefined && (
				<p className="text-xs text-muted-foreground">
					Available only with providers of these types:{" "}
					{providerTypeLabels(tool.providerTypes)}.
				</p>
			)}
			<form
				// Relative: the hidden elements of the selects in a form would
				// otherwise be placed outside `main` and make the document scroll.
				className="relative flex flex-col gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					submit();
				}}
			>
				<ToolOptionsEditor
					name={tool.name}
					schema={tool.optionsSchema}
					draft={shown}
					errors={errors}
					onChange={edit}
				/>
				<div className="flex flex-wrap items-center gap-2">
					<SaveButton saving={save.isPending} disabled={!dirty || !read.ok} />
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={(draft === null && !hasDefaults) || save.isPending}
						onClick={() => send({})}
					>
						Reset to defaults
					</Button>
					{unsaved && (
						<p className="text-xs text-muted-foreground">Unsaved changes</p>
					)}
				</div>
				{saveError !== null && (
					<p role="alert" className="text-sm text-destructive">
						Could not save: {saveError}
					</p>
				)}
			</form>
		</Section>
	);
}

export function ToolsPage() {
	const tools = useQuery(toolsQuery);
	return (
		<Page
			title="Tools"
			description="Default options of the tools. Presets and generation settings override them, and options left empty use the tool's own defaults."
		>
			{tools.isPending && <Placeholder>Loading…</Placeholder>}
			<LoadError message="Could not load the tools" error={tools.error} />
			{tools.data?.length === 0 && (
				<Placeholder>No tools are available.</Placeholder>
			)}
			{tools.data?.map((tool) => (
				<ToolSettings key={tool.name} tool={tool} />
			))}
		</Page>
	);
}
