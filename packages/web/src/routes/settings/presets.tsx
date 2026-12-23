import type { Preset } from "@caw/core/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useId, useState } from "react";
import { LoadError } from "../../components/layout/load-error.tsx";
import { Page, Placeholder, Section } from "../../components/layout/page.tsx";
import { ConfirmDialog } from "../../components/settings/confirm-dialog.tsx";
import { Field } from "../../components/settings/field.tsx";
import { PresetDialog } from "../../components/settings/preset-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../../components/ui/select.tsx";
import { ApiError, apiCall, client } from "../../lib/api.ts";
import type { AppSettings, AppSettingsPatch } from "../../lib/api-types.ts";
import { providerLabel } from "../../lib/provider-names.ts";
import {
	appSettingsQuery,
	presetsQuery,
	providersQuery,
	queryKeys,
} from "../../lib/queries.ts";

// Radix Select items cannot have an empty value.
const NONE = "__none__";

function useUpdateAppSettings() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (patch: AppSettingsPatch) =>
			apiCall(client.api.config.app.$patch({ json: patch })),
		onSuccess: (settings) => {
			queryClient.setQueryData(queryKeys.appSettings, settings);
		},
	});
}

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
	const id = useId();
	const missing = value !== null && !presets.some((p) => p.id === value);
	return (
		<Field id={id} label={label} error={undefined} hint={hint}>
			<Select
				value={value ?? NONE}
				disabled={disabled}
				onValueChange={(next) => onChange(next === NONE ? null : next)}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={NONE}>{noneLabel}</SelectItem>
					{missing && (
						<SelectItem value={value} disabled>
							Deleted preset
						</SelectItem>
					)}
					{presets.map((preset) => (
						<SelectItem key={preset.id} value={preset.id}>
							{preset.name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Field>
	);
}

function Defaults({
	settings,
	presets,
}: {
	settings: AppSettings;
	presets: readonly Preset[];
}) {
	const update = useUpdateAppSettings();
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
	const queryClient = useQueryClient();
	const presets = useQuery(presetsQuery);
	const settings = useQuery(appSettingsQuery);
	const providers = useQuery(providersQuery);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [deleting, setDeleting] = useState<Preset | null>(null);
	const list = presets.data ?? [];
	const defaultPresetId = settings.data?.defaultPresetId ?? null;
	const titlePresetId = settings.data?.titleGeneration?.presetId ?? null;

	const refreshPresets = () =>
		queryClient.invalidateQueries({ queryKey: queryKeys.presets });

	// References to the preset are cleared first: a failure in between leaves
	// the preset in place and nothing pointing at a missing one.
	const deletePreset = async (preset: Preset) => {
		const patch: AppSettingsPatch = {};
		if (defaultPresetId === preset.id) patch.defaultPresetId = null;
		if (titlePresetId === preset.id) patch.titleGeneration = null;
		if (Object.keys(patch).length > 0) {
			const updated = await apiCall(
				client.api.config.app.$patch({ json: patch }),
			);
			queryClient.setQueryData(queryKeys.appSettings, updated);
		}
		try {
			await apiCall(
				client.api.presets[":id"].$delete({ param: { id: preset.id } }),
			);
		} catch (error) {
			// Already deleted, e.g. by an attempt whose response was lost.
			if (!(error instanceof ApiError && error.hasCode("not_found"))) {
				throw error;
			}
		}
		await refreshPresets();
	};

	const loadError = presets.error ?? settings.error;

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
			<LoadError message="Could not load the presets" error={loadError} />
			{presets.data === undefined || settings.data === undefined ? (
				loadError === null && <Placeholder>Loading...</Placeholder>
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
					onSaved={() => void refreshPresets()}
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
					onConfirm={() => deletePreset(deleting)}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
		</Page>
	);
}
