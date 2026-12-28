import type { Preset } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { deletePreset, updateAppSettings } from "../../api/mutations.ts";
import {
	appSettingsQuery,
	presetsQuery,
	providersQuery,
} from "../../api/queries.ts";
import type { AppSettings } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { Page, Placeholder, Section } from "../../components/common/page.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { Button } from "../../components/ui/button.tsx";
import { providerLabel } from "../../lib/provider-names.ts";
import { PresetDialog } from "./preset-dialog.tsx";

function PresetSelect({
	label,
	hint,
	noneLabel,
	value,
	presets,
	disabled,
	onChange,
}: {
	label: string;
	hint: string;
	noneLabel: string;
	value: string | null;
	presets: readonly Preset[];
	disabled: boolean;
	onChange: (presetId: string | null) => void;
}) {
	const missing = value !== null && !presets.some((p) => p.id === value);
	return (
		<SelectField
			label={label}
			hint={hint}
			emptyLabel={noneLabel}
			options={[
				...(missing
					? [{ value, label: "Deleted preset", disabled: true }]
					: []),
				...presets.map(({ id, name }) => ({ value: id, label: name })),
			]}
			value={value}
			disabled={disabled}
			onChange={onChange}
		/>
	);
}

function Defaults({
	settings,
	presets,
}: {
	settings: AppSettings;
	presets: readonly Preset[];
}) {
	const update = useAppMutation({
		...updateAppSettings,
		failureTitle: ({ defaultPresetId }) =>
			defaultPresetId === undefined
				? "Could not change the title generation preset"
				: "Could not change the default preset",
	});
	return (
		<Section title="Defaults">
			<div className="grid gap-3 sm:grid-cols-2">
				<PresetSelect
					label="Default preset"
					hint="New chats start with this preset"
					noneLabel="None"
					value={settings.defaultPresetId}
					presets={presets}
					disabled={update.isPending}
					onChange={(defaultPresetId) => update.mutate({ defaultPresetId })}
				/>
				<PresetSelect
					label="Title generation preset"
					hint="Used to write conversation titles"
					noneLabel="Same model as the reply"
					value={settings.titleGeneration?.presetId ?? null}
					presets={presets}
					disabled={update.isPending}
					onChange={(presetId) =>
						update.mutate({
							titleGeneration: presetId === null ? null : { presetId },
						})
					}
				/>
			</div>
		</Section>
	);
}

function Badge({ children }: { children: string }) {
	return (
		<span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground">
			{children}
		</span>
	);
}

function PresetItem({
	preset,
	providerName,
	isDefault,
	isTitle,
	onEdit,
	onDelete,
}: {
	preset: Preset;
	providerName: string;
	isDefault: boolean;
	isTitle: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	return (
		<li
			aria-label={preset.name}
			className="flex items-start justify-between gap-2 rounded-lg border border-border p-4"
		>
			<div className="flex min-w-0 flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="truncate font-medium">{preset.name}</span>
					{isDefault && <Badge>Default</Badge>}
					{isTitle && <Badge>Titles</Badge>}
				</div>
				<span className="truncate text-xs text-muted-foreground">
					{providerName} · {preset.settings.model}
				</span>
			</div>
			<div className="flex shrink-0 gap-1">
				<Button type="button" variant="outline" size="sm" onClick={onEdit}>
					Edit
				</Button>
				<Button
					type="button"
					variant="destructive"
					size="sm"
					onClick={onDelete}
				>
					Delete
				</Button>
			</div>
		</li>
	);
}

type Editing = { kind: "add" } | { kind: "edit"; preset: Preset };

export function PresetsPage() {
	const presets = useQuery(presetsQuery);
	const settings = useQuery(appSettingsQuery);
	const providers = useQuery(providersQuery);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [deleting, setDeleting] = useState<Preset | null>(null);
	const list = presets.data ?? [];
	const defaultPresetId = settings.data?.defaultPresetId ?? null;
	const titlePresetId = settings.data?.titleGeneration?.presetId ?? null;

	const remove = useAppMutation({
		...deletePreset,
		// The dialog tells of errors.
		failureTitle: null,
	});

	return (
		<Page
			title="Presets"
			description="Named generation settings, and which ones are used by default."
			actions={
				<Button type="button" onClick={() => setEditing({ kind: "add" })}>
					<Plus />
					Add preset
				</Button>
			}
		>
			<LoadError message="Could not load the presets" error={presets.error} />
			<LoadError message="Could not load the settings" error={settings.error} />
			{presets.data === undefined || settings.data === undefined ? (
				presets.error === null &&
				settings.error === null && <Placeholder>Loading...</Placeholder>
			) : (
				<>
					<Defaults settings={settings.data} presets={list} />
					{list.length === 0 ? (
						<Placeholder>No presets yet.</Placeholder>
					) : (
						<ul aria-label="Presets" className="flex flex-col gap-3">
							{list.map((preset) => (
								<PresetItem
									key={preset.id}
									preset={preset}
									providerName={providerLabel(
										preset.settings.provider,
										providers.data,
									)}
									isDefault={preset.id === defaultPresetId}
									isTitle={preset.id === titlePresetId}
									onEdit={() => setEditing({ kind: "edit", preset })}
									onDelete={() => setDeleting(preset)}
								/>
							))}
						</ul>
					)}
				</>
			)}
			{editing !== null && (
				<PresetDialog
					existing={editing.kind === "edit" ? editing.preset : undefined}
					defaultProvider={providers.data?.[0]?.id ?? ""}
					onOpenChange={(open) => {
						if (!open) setEditing(null);
					}}
				/>
			)}
			{deleting !== null && (
				<ConfirmDialog
					title={`Delete ${deleting.name}?`}
					description={
						deleting.id === defaultPresetId || deleting.id === titlePresetId
							? "It is in use as a default; that setting is cleared. Conversations that started from it keep their settings."
							: "Conversations that started from it keep their settings."
					}
					confirmLabel="Delete"
					failureTitle={`Could not delete the preset "${deleting.name}"`}
					onConfirm={() => remove.mutateAsync(deleting.id)}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
		</Page>
	);
}
