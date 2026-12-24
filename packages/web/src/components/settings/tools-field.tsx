import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { errorMessage } from "../../lib/api.ts";
import { toolsQuery } from "../../lib/queries.ts";
import {
	disableTool,
	enableTool,
	type FieldErrors,
	isToolLocked,
	type SettingsForm,
	setToolOptions,
	type ToolRow,
	toolOptionErrors,
	toolRows,
} from "../../lib/settings-form.ts";
import type {
	ToolOptionErrors,
	ToolOptionsDraft,
} from "../../lib/tool-options.ts";
import { Field, invalidProps } from "../common/field.tsx";
import { Input } from "../ui/input.tsx";
import { Switch } from "../ui/switch.tsx";
import { ToolOptionsEditor } from "./tool-options-editor.tsx";

function ToolItem({
	row,
	listed,
	locked,
	errors,
	onToggle,
	onOptionsChange,
}: {
	row: ToolRow;
	// Whether the list of available tools was loaded.
	listed: boolean;
	// Used by the URL prefetch, so it cannot be turned off.
	locked: boolean;
	errors: ToolOptionErrors;
	onToggle: (enabled: boolean) => void;
	onOptionsChange: (options: ToolOptionsDraft) => void;
}) {
	const switchId = useId();
	let description = row.description;
	if (description === undefined && listed) {
		description = "This tool is no longer available. Turn it off to remove it.";
	}
	return (
		<div className="flex flex-col gap-3 rounded-md border border-border p-3">
			<div className="flex items-start gap-3">
				<Switch
					id={switchId}
					className="mt-0.5"
					checked={row.enabled}
					disabled={locked}
					onCheckedChange={onToggle}
				/>
				<div className="flex min-w-0 flex-col gap-0.5">
					<label htmlFor={switchId} className="font-mono text-xs font-medium">
						{row.name}
					</label>
					{locked && (
						<p className="text-xs text-muted-foreground">
							In use by the URL prefetch
						</p>
					)}
					{description !== undefined && (
						<p
							className={
								row.description === undefined
									? "text-xs text-warning"
									: "text-xs text-muted-foreground"
							}
						>
							{description}
						</p>
					)}
				</div>
			</div>
			{row.enabled && (
				<ToolOptionsEditor
					name={row.name}
					schema={row.optionsSchema}
					draft={row.options}
					defaults={row.defaults}
					errors={errors}
					onChange={onOptionsChange}
				/>
			)}
		</div>
	);
}

// The tools the model may call, with their options, and the step limit.
export function ToolsField({
	form,
	errors,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	onChange: (form: SettingsForm) => void;
}) {
	const maxStepsId = useId();
	const tools = useQuery(toolsQuery);
	const rows = toolRows(tools.data ?? [], form.tools);

	return (
		<fieldset className="flex flex-col gap-3">
			<legend className="mb-1 text-xs font-medium">Tools</legend>
			<p className="text-xs text-muted-foreground">
				Tools the model can call while writing a reply. The app runs them and
				records the results. Options left empty use the defaults set on the{" "}
				<a
					href="/settings/tools"
					target="_blank"
					rel="noreferrer"
					className="text-primary underline-offset-4 hover:underline"
				>
					Tools settings page
				</a>
				.
			</p>
			{tools.isPending && (
				<p className="text-xs text-muted-foreground">Loading tools...</p>
			)}
			{tools.isError && (
				<p className="text-xs text-destructive">
					Could not list the tools: {errorMessage(tools.error)}
				</p>
			)}
			{tools.isSuccess && rows.length === 0 && (
				<p className="text-xs text-muted-foreground">No tools are available.</p>
			)}
			{errors.tools !== undefined && (
				<p className="text-xs text-destructive">{errors.tools}</p>
			)}
			{rows.map((row) => (
				<ToolItem
					key={row.name}
					row={row}
					listed={tools.isSuccess}
					locked={isToolLocked(form, row.name)}
					errors={toolOptionErrors(errors, row.name)}
					onToggle={(enabled) =>
						onChange(
							enabled
								? enableTool(form, row.name)
								: disableTool(form, row.name),
						)
					}
					onOptionsChange={(options) =>
						onChange(setToolOptions(form, row.name, options))
					}
				/>
			))}
			<Field
				id={maxStepsId}
				label="Max steps"
				error={errors.maxSteps}
				hint="The most model calls per reply when tools are on. Leave empty for the default (8)."
			>
				<Input
					id={maxStepsId}
					className="sm:w-32"
					inputMode="numeric"
					placeholder="8"
					autoComplete="off"
					value={form.maxSteps}
					onChange={(event) =>
						onChange({ ...form, maxSteps: event.target.value })
					}
					{...invalidProps(maxStepsId, errors.maxSteps)}
				/>
			</Field>
		</fieldset>
	);
}
