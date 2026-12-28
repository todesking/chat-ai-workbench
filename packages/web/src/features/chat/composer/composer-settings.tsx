import {
	type GenerationSettings,
	getPresetStatus,
	type JsonObject,
	type Preset,
	type PresetStatus,
	presetToSettings,
} from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronDown, FileDiff, SlidersHorizontal, Undo2 } from "lucide-react";
import { Suspense, useState } from "react";
import { presetsQuery, providersQuery } from "../../../api/queries.ts";
import { IconTooltip } from "../../../components/common/icon-tooltip.tsx";
import { Button } from "../../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu.tsx";
import { providerLabel } from "../../../lib/provider-names.ts";
import { LazyGenerationSettingsDialog } from "../../settings/lazy.ts";
import {
	applyPatch,
	isEmptyPatch,
	settingsPatch,
} from "../../settings/settings-form.ts";
import { LazyPresetDiffDialog } from "../lazy.ts";

function presetLabel(status: PresetStatus): string {
	switch (status.kind) {
		case "none":
			return "No preset";
		case "deleted":
			return "Deleted preset";
		default:
			return status.preset.name;
	}
}

// Shortened where the composer has no room for it next to the names; the
// button discarding the changes takes some of that room.
function ModifiedMark({ hasDiscard }: { hasDiscard: boolean }) {
	return (
		<>
			<span
				className={cn(
					"hidden text-warning",
					hasDiscard ? "@sm:inline" : "@xs:inline",
				)}
			>
				(modified)
			</span>
			<span
				aria-hidden="true"
				className={cn("text-warning", hasDiscard ? "@sm:hidden" : "@xs:hidden")}
			>
				*
			</span>
		</>
	);
}

// The settings the next message is generated with: the effective settings
// at the generation position (`base`) with the unsent changes (`patch`).
export function ComposerSettings({
	base,
	loading,
	error,
	patch,
	onPatchChange,
}: {
	base: GenerationSettings | undefined;
	loading: boolean;
	error: string | null;
	patch: JsonObject;
	onPatchChange: (patch: JsonObject) => void;
}) {
	const [editing, setEditing] = useState(false);
	// Taken when opened: the settings cannot change while the dialog is open.
	const [diff, setDiff] = useState<{
		preset: Preset;
		settings: GenerationSettings;
	} | null>(null);
	const presets = useQuery(presetsQuery);
	const providers = useQuery(providersQuery);

	if (base === undefined) {
		if (loading) {
			return (
				<p className="px-1 text-xs text-muted-foreground">
					Loading settings...
				</p>
			);
		}
		const message = error ?? "No generation settings";
		return (
			<p className="truncate px-1 text-xs text-destructive" title={message}>
				{message}
			</p>
		);
	}

	const settings = applyPatch(base, patch);
	const status = getPresetStatus(settings, presets.data ?? []);
	const changed = !isEmptyPatch(patch);

	const choosePreset = (presetId: string) => {
		const preset = presets.data?.find((p) => p.id === presetId);
		if (preset === undefined) return;
		const result = settingsPatch(base, presetToSettings(preset));
		if (result.ok) onPatchChange(result.patch);
	};

	return (
		<div className="flex min-w-0 items-center gap-1">
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						aria-label="Preset"
						className="min-w-0 shrink"
					>
						<span className="truncate">{presetLabel(status)}</span>
						{status.kind === "modified" && (
							<ModifiedMark hasDiscard={changed} />
						)}
						<ChevronDown />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start">
					{(presets.data ?? []).length === 0 ? (
						<DropdownMenuItem disabled>No presets</DropdownMenuItem>
					) : (
						presets.data?.map((preset) => (
							<DropdownMenuItem
								key={preset.id}
								onSelect={() => choosePreset(preset.id)}
							>
								{preset.name}
							</DropdownMenuItem>
						))
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			{status.kind === "modified" && (
				<IconTooltip label="View diff from the preset">
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label="View diff from the preset"
						onClick={() => setDiff({ preset: status.preset, settings })}
					>
						<FileDiff />
					</Button>
				</IconTooltip>
			)}
			{/* Keeps some of the model name while the preset name shrinks. */}
			<span
				className="max-w-fit shrink-0 grow basis-8 truncate text-xs text-muted-foreground @2xs:basis-16"
				title={`${providerLabel(settings.provider, providers.data)} / ${settings.model}`}
			>
				{settings.model}
			</span>
			<IconTooltip label="Generation settings">
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label="Generation settings"
					onClick={() => setEditing(true)}
				>
					<SlidersHorizontal />
				</Button>
			</IconTooltip>
			{changed && (
				<IconTooltip label="Discard settings changes">
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label="Discard settings changes"
						onClick={() => onPatchChange({})}
					>
						<Undo2 />
					</Button>
				</IconTooltip>
			)}
			{editing && (
				<Suspense fallback={null}>
					<LazyGenerationSettingsDialog
						title="Generation settings"
						description="Changes apply to the next message you send."
						submitLabel="Apply"
						initial={settings}
						base={base}
						presets={presets.data}
						onSubmit={onPatchChange}
						failureTitle={null}
						onOpenChange={setEditing}
					/>
				</Suspense>
			)}
			{diff !== null && (
				<Suspense fallback={null}>
					<LazyPresetDiffDialog
						preset={diff.preset}
						settings={diff.settings}
						onOpenChange={(open) => {
							if (!open) setDiff(null);
						}}
					/>
				</Suspense>
			)}
		</div>
	);
}
