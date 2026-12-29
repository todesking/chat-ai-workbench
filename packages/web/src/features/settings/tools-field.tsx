import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { toolsQuery } from "../../api/queries.ts";
import type { ProviderType } from "../../api/types.ts";
import { Badge } from "../../components/common/badge.tsx";
import { TextField } from "../../components/common/field.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { providerTypeLabels } from "./provider-form.ts";
import { type FieldErrors, toolOptionErrors } from "./settings-fields.ts";
import {
	disableTool,
	enableTool,
	isToolLocked,
	type SettingsForm,
	setToolOptions,
} from "./settings-form.ts";
import {
	PROVIDER_SPECIFIC,
	type ToolRow,
	toolRows,
} from "./settings-form-view.ts";
import type { ToolOptionErrors, ToolOptionsDraft } from "./tool-options.ts";
import { ToolOptionsEditor } from "./tool-options-editor.tsx";

// Shown for a tool that the chosen provider cannot run.
function ProviderTypesNote({
	types,
	enabled,
}: {
	types: readonly ProviderType[];
	enabled: boolean;
}) {
	const available = `Available only with providers of these types: ${providerTypeLabels(types)}.`;
	return enabled ? (
		<p className="text-xs text-warning">
			The chosen provider does not have this tool, so generations will fail
			while it is on. {available}
		</p>
	) : (
		<p className="text-xs text-muted-foreground">{available}</p>
	);
}

function ToolItem({
	row,
	providerType,
	listed,
	locked,
	errors,
	onToggle,
	onOptionsChange,
}: {
	row: ToolRow;
	providerType: ProviderType | undefined;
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
					<div className="flex flex-wrap items-center gap-x-2">
						<label htmlFor={switchId} className="font-mono text-xs font-medium">
							{row.name}
						</label>
						{row.providerTypes !== undefined && (
							<Badge>{PROVIDER_SPECIFIC}</Badge>
						)}
					</div>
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
					{row.providerTypes !== undefined &&
						providerType !== undefined &&
						!row.providerTypes.includes(providerType) && (
							<ProviderTypesNote
								types={row.providerTypes}
								enabled={row.enabled}
							/>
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
	providerType,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	// Of the chosen provider; undefined while it is not known.
	providerType: ProviderType | undefined;
	onChange: (form: SettingsForm) => void;
}) {
	const tools = useQuery(toolsQuery);
	const rows = toolRows(tools.data ?? [], form.tools);

	return (
		<fieldset className="flex flex-col gap-3">
			<legend className="mb-1 text-xs font-medium">Tools</legend>
			<p className="text-xs text-muted-foreground">
				Tools the model can call while writing a reply. The app runs them,
				except those the provider runs, and records the results. Options left
				empty use the defaults set on the{" "}
				<TextLink>
					<a href="/settings/tools" target="_blank" rel="noreferrer">
						Tools settings page
					</a>
				</TextLink>
				.
			</p>
			{tools.isPending && (
				<p className="text-xs text-muted-foreground">Loading tools…</p>
			)}
			<LoadError
				message="Could not load the tools"
				error={tools.error}
				className="text-xs"
			/>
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
					providerType={providerType}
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
			<TextField
				label="Max steps"
				error={errors.maxSteps}
				hint="The most model calls per reply when tools are on. Leave empty for the default (8)."
				className="sm:w-32"
				inputMode="numeric"
				placeholder="8"
				value={form.maxSteps}
				onChange={(maxSteps) => onChange({ ...form, maxSteps })}
			/>
		</fieldset>
	);
}
