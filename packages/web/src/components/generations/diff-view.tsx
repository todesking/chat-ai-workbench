import type {
	GenerationSettings,
	JsonValue,
	Preset,
	PresetSettings,
} from "@caw/shared";
import { cn } from "cn";
import { type ReactNode, useMemo, useState } from "react";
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
import { Placeholder } from "../common/page.tsx";
import { Button } from "../ui/button.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table.tsx";

// What the compared settings are: the column header of their values and their
// name in sentences ("this generation").
export type DiffTarget = {
	label: string;
	name: string;
};

const GENERATION_TARGET: DiffTarget = {
	label: "This generation",
	name: "this generation",
};

// The differences of settings from the current values of their preset.
export function PresetDiff({
	preset,
	settings,
	target,
}: {
	preset: Preset;
	settings: GenerationSettings;
	target?: DiffTarget;
}) {
	return (
		<DiffView
			base={preset.settings}
			target={settings}
			targetText={target}
			comparePresetId={false}
			baseLabel="Preset"
			baseName="the preset"
			note={`Compared with the current values of preset "${preset.name}".`}
			same={`Same as the current values of preset "${preset.name}".`}
		/>
	);
}

export type FormatValue = (key: string, value: JsonValue | undefined) => string;

export function DiffView({
	base,
	target,
	targetText = GENERATION_TARGET,
	comparePresetId,
	baseLabel,
	baseName,
	formatValue = (_key, value) => formatSettingsValue(value),
	note,
	same,
}: {
	base: PresetSettings | GenerationSettings;
	target: GenerationSettings;
	targetText?: DiffTarget;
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
		return <Placeholder>{same}</Placeholder>;
	}
	return (
		<div className="flex flex-col gap-5">
			<Placeholder>{note}</Placeholder>
			<Block title="Settings">
				{rows.length === 0 ? (
					<Placeholder>No differences.</Placeholder>
				) : (
					<SettingsTable
						rows={rows}
						baseLabel={baseLabel}
						targetLabel={targetText.label}
						formatValue={formatValue}
					/>
				)}
			</Block>
			<Block title="System prompt">
				{prompt.kind === "same" ? (
					<Placeholder>No differences.</Placeholder>
				) : (
					<PromptDiff
						diff={prompt}
						baseName={baseName}
						targetName={targetText.name}
					/>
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
	targetLabel,
	formatValue,
}: {
	rows: SettingsDiffRow[];
	baseLabel: string;
	targetLabel: string;
	formatValue: FormatValue;
}) {
	return (
		<Table aria-label="Settings differences">
			<TableHeader>
				<TableRow>
					<TableHead>Setting</TableHead>
					<TableHead>Change</TableHead>
					<TableHead>{baseLabel}</TableHead>
					<TableHead>{targetLabel}</TableHead>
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
	targetName,
}: {
	diff: Extract<SystemPromptDiff, { kind: "changed" }>;
	baseName: string;
	targetName: string;
}) {
	const missingNewline =
		diff.missingNewlineAtEnd === undefined
			? null
			: `No newline at the end of ${
					diff.missingNewlineAtEnd === "base"
						? `${baseName}'s`
						: `${targetName}'s`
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
