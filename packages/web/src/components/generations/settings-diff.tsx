import {
	type GenerationSettings,
	getPresetStatus,
	type Preset,
} from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { ApiError, errorMessage } from "../../lib/api.ts";
import { presetLabel } from "../../lib/generation-details.ts";
import { generationQuery, presetsQuery } from "../../lib/queries.ts";
import { formatSettingsValue } from "../../lib/settings-diff.ts";
import { LoadError } from "../common/load-error.tsx";
import { Placeholder } from "../common/page.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { DiffView, PresetDiff } from "./diff-view.tsx";
import type { GenerationData } from "./generation-overview.tsx";

export type DiffBase = "preset" | "previous" | "version";

const BASE_LABELS: Record<DiffBase, string> = {
	preset: "Preset",
	previous: "Previous reply",
	version: "Previous version",
};

function isDiffBase(value: string): value is DiffBase {
	return value === "preset" || value === "previous" || value === "version";
}

function BaseSelect({
	value,
	onChange,
}: {
	value: DiffBase;
	onChange: (base: DiffBase) => void;
}) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs font-medium">
				Compare with
			</label>
			<Select
				value={value}
				onValueChange={(next) => {
					if (isDiffBase(next)) onChange(next);
				}}
			>
				<SelectTrigger id={id} size="sm" className="w-40">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="preset">{BASE_LABELS.preset}</SelectItem>
					<SelectItem value="previous">{BASE_LABELS.previous}</SelectItem>
					<SelectItem value="version">{BASE_LABELS.version}</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}

// The differences of a generation's settings from its preset (current values),
// from the previous reply's or from the previous version's (the reply listed
// before it among its siblings). Without a chosen base, the preset is used
// when it can be compared with.
export function SettingsDiff({
	generation,
	base,
	onBaseChange,
}: {
	generation: GenerationData;
	base: DiffBase | undefined;
	onBaseChange: (base: DiffBase) => void;
}) {
	const presets = useQuery(presetsQuery);
	if (presets.isPending) return <Placeholder>Loading...</Placeholder>;
	if (presets.data === undefined) {
		return (
			<Placeholder>{`Failed to load the presets: ${errorMessage(presets.error)}`}</Placeholder>
		);
	}
	const presetStatus = getPresetStatus(generation.settings, presets.data);
	const selected =
		base ??
		(presetStatus.kind === "modified" || presetStatus.kind === "unmodified"
			? "preset"
			: "previous");
	return (
		<div className="flex flex-col gap-4">
			<LoadError message="Failed to load the presets" error={presets.error} />
			<BaseSelect value={selected} onChange={onBaseChange} />
			{selected === "preset" ? (
				presetStatus.kind === "none" ? (
					<Placeholder>This generation has no preset.</Placeholder>
				) : presetStatus.kind === "deleted" ? (
					<Placeholder>
						{`The preset of this generation (${presetStatus.presetId}) has been deleted.`}
					</Placeholder>
				) : (
					<PresetDiff
						preset={presetStatus.preset}
						settings={generation.settings}
					/>
				)
			) : selected === "previous" ? (
				generation.previousGenerationId === null ? (
					<Placeholder>There is no previous reply in this branch.</Placeholder>
				) : (
					<GenerationDiff
						key="previous"
						baseGenerationId={generation.previousGenerationId}
						texts={PREVIOUS_REPLY_TEXTS}
						settings={generation.settings}
						presets={presets.data}
					/>
				)
			) : generation.previousVersionGenerationId === null ? (
				<Placeholder>There is no previous version of this reply.</Placeholder>
			) : (
				<GenerationDiff
					key="version"
					baseGenerationId={generation.previousVersionGenerationId}
					texts={PREVIOUS_VERSION_TEXTS}
					settings={generation.settings}
					presets={presets.data}
				/>
			)}
		</div>
	);
}

type GenerationDiffTexts = {
	baseLabel: string;
	// What the base is, after "the": "previous reply".
	name: string;
	// Prefix of the note, before the linked name.
	notePrefix: string;
	samePrefix: string;
};

const PREVIOUS_REPLY_TEXTS: GenerationDiffTexts = {
	baseLabel: BASE_LABELS.previous,
	name: "previous reply",
	notePrefix: "Compared with the settings of the",
	samePrefix: "Same as the settings of the",
};

const PREVIOUS_VERSION_TEXTS: GenerationDiffTexts = {
	baseLabel: BASE_LABELS.version,
	name: "previous version",
	notePrefix: "Compared with the settings of the reply's",
	samePrefix: "Same as the settings of the reply's",
};

function GenerationDiff({
	baseGenerationId,
	texts,
	settings,
	presets,
}: {
	baseGenerationId: string;
	texts: GenerationDiffTexts;
	settings: GenerationSettings;
	presets: readonly Preset[];
}) {
	const base = useQuery(generationQuery(baseGenerationId));
	if (base.isPending) return <Placeholder>Loading...</Placeholder>;
	if (base.data === undefined) {
		const notFound =
			base.error instanceof ApiError && base.error.status === 404;
		return (
			<Placeholder>
				{notFound
					? `The ${texts.name}'s generation does not exist.`
					: `Failed to load the ${texts.name}: ${errorMessage(base.error)}`}
			</Placeholder>
		);
	}
	const link = (
		<Link
			to="/generations/$generationId"
			params={{ generationId: baseGenerationId }}
			className="text-primary underline-offset-4 hover:underline"
		>
			{texts.name}
		</Link>
	);
	return (
		<>
			<LoadError
				message={`Failed to load the ${texts.name}`}
				error={base.error}
			/>
			<DiffView
				base={base.data.settings}
				target={settings}
				comparePresetId
				baseLabel={texts.baseLabel}
				baseName={`the ${texts.name}`}
				formatValue={(key, value) =>
					key === "presetId" && typeof value === "string"
						? (presetLabel(value, presets) ?? value)
						: formatSettingsValue(value)
				}
				note={
					<>
						{texts.notePrefix} {link}.
					</>
				}
				same={
					<>
						{texts.samePrefix} {link}.
					</>
				}
			/>
		</>
	);
}
