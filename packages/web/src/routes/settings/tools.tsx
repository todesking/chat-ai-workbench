import type { JsonObject } from "@caw/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Page, Placeholder, Section } from "../../components/common/page.tsx";
import { ToolOptionsEditor } from "../../components/settings/tool-options-editor.tsx";
import { Button } from "../../components/ui/button.tsx";
import { errorMessage, toApiError } from "../../lib/api.ts";
import { updateToolOptions } from "../../lib/mutations.ts";
import { toolsQuery } from "../../lib/queries.ts";
import type { ToolInfo } from "../../lib/settings-form.ts";
import {
	optionIssueErrors,
	optionsDraft,
	readToolOptions,
	type ToolOptionErrors,
	type ToolOptionsDraft,
} from "../../lib/tool-options.ts";

const NO_ERRORS: ToolOptionErrors = { fields: {} };

function ToolSettings({ tool }: { tool: ToolInfo }) {
	// Null while not edited: the form follows the saved defaults.
	const [draft, setDraft] = useState<ToolOptionsDraft | null>(null);
	const [issues, setIssues] = useState<ToolOptionErrors | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const save = useMutation({
		...updateToolOptions,
		meta: { suppressErrorToast: true },
		onMutate: () => {
			setIssues(null);
			setSaveError(null);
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

	const submit = (options: JsonObject) =>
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

	const edit = (next: ToolOptionsDraft) => {
		setDraft(next);
		setIssues(null);
		setSaveError(null);
		// Resetting while saving would let a second save be sent.
		if (!save.isPending) save.reset();
	};

	return (
		<Section title={tool.name} description={tool.description}>
			<ToolOptionsEditor
				name={tool.name}
				schema={tool.optionsSchema}
				draft={shown}
				errors={errors}
				onChange={edit}
			/>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					disabled={draft === null || !read.ok || save.isPending}
					onClick={() => {
						if (read.ok) submit(read.value);
					}}
				>
					Save
				</Button>
				<Button
					type="button"
					variant="outline"
					disabled={(draft === null && !hasDefaults) || save.isPending}
					onClick={() => submit({})}
				>
					Reset to defaults
				</Button>
				{save.isSuccess && draft === null && (
					<p role="status" className="text-sm text-muted-foreground">
						Saved
					</p>
				)}
			</div>
			{saveError !== null && (
				<p role="alert" className="text-sm text-destructive">
					Could not save: {saveError}
				</p>
			)}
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
			{tools.isPending && <Placeholder>Loading...</Placeholder>}
			{tools.isError && (
				<p className="text-sm text-destructive">
					Could not list the tools: {errorMessage(tools.error)}
				</p>
			)}
			{tools.data?.length === 0 && (
				<Placeholder>No tools are available.</Placeholder>
			)}
			{tools.data?.map((tool) => (
				<ToolSettings key={tool.name} tool={tool} />
			))}
		</Page>
	);
}
