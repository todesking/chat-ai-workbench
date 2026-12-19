import {
	type GenerationSettings,
	getPresetStatus,
	type JsonValue,
	type Preset,
	type PresetSettings,
} from "@caw/core/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactNode, useId, useMemo, useState } from "react";
import { ApiError, errorMessage } from "../../lib/api.ts";
import { presetLabel } from "../../lib/generation-details.ts";
import { generationQuery, presetsQuery } from "../../lib/queries.ts";
import {
	type CommonLine,
	formatSettingsValue,
	highlightSegments,
	type PromptDiffLine,
	type SettingsDiffKind,
	type SettingsDiffRow,
	type SystemPromptDiff,
	settingsDiffRows,
	systemPromptDiff,
} from "../../lib/settings-diff.ts";
import { Button } from "../ui/button.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table.tsx";
import type { GenerationData } from "./generation-overview.tsx";
import { Status } from "./json-view.tsx";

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
	if (presets.isPending) return <Status>Loading...</Status>;
	if (presets.isError) {
		return (
			<Status>{`Failed to load the presets: ${errorMessage(presets.error)}`}</Status>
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
			<BaseSelect value={selected} onChange={onBaseChange} />
			{selected === "preset" ? (
				presetStatus.kind === "none" ? (
					<Status>This generation has no preset.</Status>
				) : presetStatus.kind === "deleted" ? (
					<Status>
						{`The preset of this generation (${presetStatus.presetId}) has been deleted.`}
					</Status>
				) : (
					<PresetDiff
						preset={presetStatus.preset}
						settings={generation.settings}
					/>
				)
			) : selected === "previous" ? (
				generation.previousGenerationId === null ? (
					<Status>There is no previous reply in this branch.</Status>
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
				<Status>There is no previous version of this reply.</Status>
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

function PresetDiff({
	preset,
	settings,
}: {
	preset: Preset;
	settings: GenerationSettings;
}) {
	return (
		<DiffView
			base={preset.settings}
			target={settings}
			comparePresetId={false}
			baseLabel={BASE_LABELS.preset}
			baseName="the preset"
			note={`Compared with the current values of preset "${preset.name}".`}
			same={`Same as the current values of preset "${preset.name}".`}
		/>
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
	if (base.isPending) return <Status>Loading...</Status>;
	if (base.isError) {
		const notFound =
			base.error instanceof ApiError && base.error.status === 404;
		return (
			<Status>
				{notFound
					? `The ${texts.name}'s generation does not exist.`
					: `Failed to load the ${texts.name}: ${errorMessage(base.error)}`}
			</Status>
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
	);
}

type FormatValue = (key: string, value: JsonValue | undefined) => string;

function DiffView({
	base,
	target,
	comparePresetId,
	baseLabel,
	baseName,
	formatValue = (_key, value) => formatSettingsValue(value),
	note,
	same,
}: {
	base: PresetSettings | GenerationSettings;
	target: GenerationSettings;
	comparePresetId: boolean;
	baseLabel: string;
	baseName: string;
	formatValue?: FormatValue;
	note: ReactNode;
	same: ReactNode;
}) {
	const rows = useMemo(
		() => settingsDiffRows(base, target, { comparePresetId }),
		[base, target, comparePresetId],
	);
	const prompt = useMemo(
		() => systemPromptDiff(base.system, target.system),
		[base.system, target.system],
	);
	if (rows.length === 0 && prompt.kind === "same") {
		return <Status>{same}</Status>;
	}
	return (
		<div className="flex flex-col gap-5">
			<Status>{note}</Status>
			<Block title="Settings">
				{rows.length === 0 ? (
					<Status>No differences.</Status>
				) : (
					<SettingsTable
						rows={rows}
						baseLabel={baseLabel}
						formatValue={formatValue}
					/>
				)}
			</Block>
			<Block title="System prompt">
				{prompt.kind === "same" ? (
					<Status>No differences.</Status>
				) : (
					<PromptDiff diff={prompt} baseName={baseName} />
				)}
			</Block>
		</div>
	);
}

function Block({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title} className="flex flex-col gap-2">
			<h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
			{children}
		</section>
	);
}

const KIND_LABELS: Record<SettingsDiffKind, string> = {
	added: "Added",
	removed: "Removed",
	changed: "Changed",
};

const KIND_STYLES: Record<SettingsDiffKind, string> = {
	added: "text-success",
	removed: "text-destructive",
	changed: "text-warning",
};

function ValueCell({
	value,
	text,
	marked,
}: {
	value: JsonValue | undefined;
	text: string;
	marked: string | false;
}) {
	return (
		<TableCell
			className={cn(
				"align-top font-mono text-xs wrap-anywhere whitespace-normal",
				value === undefined && "text-muted-foreground",
				marked,
			)}
		>
			{text}
		</TableCell>
	);
}

function SettingsTable({
	rows,
	baseLabel,
	formatValue,
}: {
	rows: SettingsDiffRow[];
	baseLabel: string;
	formatValue: FormatValue;
}) {
	return (
		<Table aria-label="Settings differences">
			<TableHeader>
				<TableRow>
					<TableHead>Setting</TableHead>
					<TableHead>Change</TableHead>
					<TableHead>{baseLabel}</TableHead>
					<TableHead>This generation</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((row) => (
					<TableRow key={row.key}>
						<TableCell className="align-top font-mono text-xs wrap-anywhere whitespace-normal">
							{row.key}
						</TableCell>
						<TableCell
							className={cn(
								"align-top text-xs font-medium",
								KIND_STYLES[row.kind],
							)}
						>
							{KIND_LABELS[row.kind]}
						</TableCell>
						<ValueCell
							value={row.base}
							text={formatValue(row.key, row.base)}
							marked={row.kind !== "added" && "bg-diff-removed"}
						/>
						<ValueCell
							value={row.target}
							text={formatValue(row.key, row.target)}
							marked={row.kind !== "removed" && "bg-diff-added"}
						/>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function DiffLine({ line }: { line: PromptDiffLine }) {
	const segments =
		line.kind === "common"
			? [{ text: line.text, highlight: false }]
			: highlightSegments(line.text, line.highlights);
	const content = segments.map((segment, index) =>
		segment.highlight ? (
			// Segments of a line never move.
			// biome-ignore lint/suspicious/noArrayIndexKey: see above
			<mark key={index} className={cn("text-inherit", MARK_STYLES[line.kind])}>
				{segment.text}
			</mark>
		) : (
			segment.text
		),
	);
	const text =
		line.kind === "removed" ? (
			<del className="no-underline">{content}</del>
		) : line.kind === "added" ? (
			<ins className="no-underline">{content}</ins>
		) : (
			content
		);
	return (
		<div className={cn("flex", LINE_STYLES[line.kind])}>
			<span
				aria-hidden
				className="w-6 shrink-0 text-center text-muted-foreground select-none"
			>
				{LINE_SIGNS[line.kind]}
			</span>
			<span className="min-h-4 min-w-0 flex-1 pr-2 wrap-anywhere whitespace-pre-wrap">
				{text}
			</span>
		</div>
	);
}

const LINE_SIGNS: Record<PromptDiffLine["kind"], string> = {
	common: " ",
	removed: "-",
	added: "+",
};

const LINE_STYLES: Record<PromptDiffLine["kind"], string> = {
	common: "",
	removed: "bg-diff-removed",
	added: "bg-diff-added",
};

const MARK_STYLES: Record<PromptDiffLine["kind"], string> = {
	common: "bg-transparent",
	removed: "bg-diff-removed-strong",
	added: "bg-diff-added-strong",
};

function CollapsedLines({ lines }: { lines: CommonLine[] }) {
	const [open, setOpen] = useState(false);
	if (open) {
		return lines.map((line) => <DiffLine key={line.baseLine} line={line} />);
	}
	return (
		<Button
			type="button"
			variant="ghost"
			size="xs"
			className="w-full justify-start font-sans text-muted-foreground"
			onClick={() => setOpen(true)}
		>
			{lines.length === 1
				? "1 line unchanged"
				: `${lines.length} lines unchanged`}
		</Button>
	);
}

function PromptDiff({
	diff,
	baseName,
}: {
	diff: Extract<SystemPromptDiff, { kind: "changed" }>;
	baseName: string;
}) {
	const missingNewline =
		diff.missingNewlineAtEnd === undefined
			? null
			: `No newline at the end of ${
					diff.missingNewlineAtEnd === "base"
						? `${baseName}'s`
						: "this generation's"
				} system prompt.`;
	return (
		<section
			aria-label="System prompt differences"
			className="flex flex-col overflow-hidden rounded-md bg-code-background py-2 font-mono text-xs"
		>
			{diff.items.map((item) =>
				item.kind === "collapsed" ? (
					<CollapsedLines
						key={`collapsed-${item.lines[0]?.baseLine}`}
						lines={item.lines}
					/>
				) : (
					<DiffLine key={lineKey(item)} line={item} />
				),
			)}
			{missingNewline !== null && (
				<p className="px-6 font-sans text-muted-foreground">{missingNewline}</p>
			)}
		</section>
	);
}

function lineKey(line: PromptDiffLine): string {
	switch (line.kind) {
		case "common":
			return `common-${line.baseLine}`;
		case "removed":
			return `removed-${line.baseLine}`;
		case "added":
			return `added-${line.targetLine}`;
	}
}
