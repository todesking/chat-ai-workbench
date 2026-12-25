import {
	type GenerationSettings,
	type JsonValue,
	jsonEquals,
	type PresetSettings,
} from "@caw/shared";
import { diffArrays, diffLines } from "diff";

export type SettingsDiffKind = "added" | "removed" | "changed";

export type SettingsDiffRow = {
	key: string;
	base: JsonValue | undefined;
	target: JsonValue | undefined;
	kind: SettingsDiffKind;
};

export type SettingsDiffOptions = {
	// Off when comparing with a preset, whose settings have no presetId.
	comparePresetId: boolean;
};

type Candidate = [
	key: string,
	base: JsonValue | undefined,
	target: JsonValue | undefined,
];

type JsonMap = Readonly<Record<string, JsonValue | undefined>>;

function mapCandidates(
	prefix: string,
	base: JsonMap | undefined,
	target: JsonMap | undefined,
): Candidate[] {
	const names = new Set([
		...Object.keys(base ?? {}),
		...Object.keys(target ?? {}),
	]);
	return [...names]
		.sort()
		.map((name) => [`${prefix}.${name}`, base?.[name], target?.[name]]);
}

type FieldKind = "value" | "map" | "own diff";

// How each settings field is compared; a new field fails the type check here
// until it is listed, and `settingsDiffRows` builds its rows from this table.
const DIFFED_FIELDS = {
	provider: "value",
	model: "value",
	presetId: "value",
	system: "own diff",
	params: "map",
	providerOptions: "map",
	extraBody: "map",
	tools: "map",
	maxSteps: "value",
	compactThreshold: "value",
	elideToolResultsThreshold: "value",
	prefetchUrls: "map",
} as const satisfies Record<keyof GenerationSettings, FieldKind>;

function scalar(value: unknown): string | number | undefined {
	return typeof value === "string" || typeof value === "number"
		? value
		: undefined;
}

function jsonMap(value: unknown): JsonMap | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? Object.fromEntries(Object.entries(value))
		: undefined;
}

// The rows where `target` differs from `base`, in display order; `system` is
// left out (it has its own diff).
export function settingsDiffRows(
	base: PresetSettings | GenerationSettings,
	target: GenerationSettings,
	options: SettingsDiffOptions,
): SettingsDiffRow[] {
	const baseFields: Partial<GenerationSettings> = base;
	const candidates: Candidate[] = [];
	for (const [key, kind] of Object.entries(DIFFED_FIELDS)) {
		if (key === "presetId" && !options.comparePresetId) continue;
		const baseValue: unknown = Object.entries(baseFields).find(
			([name]) => name === key,
		)?.[1];
		const targetValue: unknown = Object.entries(target).find(
			([name]) => name === key,
		)?.[1];
		if (kind === "value") {
			candidates.push([key, scalar(baseValue), scalar(targetValue)]);
		} else if (kind === "map") {
			candidates.push(
				...mapCandidates(key, jsonMap(baseValue), jsonMap(targetValue)),
			);
		}
	}
	return candidates
		.filter(([, baseValue, targetValue]) => !jsonEquals(baseValue, targetValue))
		.map(([key, baseValue, targetValue]) => ({
			key,
			base: baseValue,
			target: targetValue,
			kind:
				baseValue === undefined
					? "added"
					: targetValue === undefined
						? "removed"
						: "changed",
		}));
}

export function formatSettingsValue(value: JsonValue | undefined): string {
	return value === undefined ? "Unset" : JSON.stringify(value);
}

// Common lines farther than this from a change are collapsed.
export const DIFF_CONTEXT_LINES = 3;

// Offsets into the line's text, end exclusive.
export type TextRange = { start: number; end: number };

export type CommonLine = {
	kind: "common";
	text: string;
	baseLine: number;
	targetLine: number;
};
export type RemovedLine = {
	kind: "removed";
	text: string;
	baseLine: number;
	highlights: TextRange[];
};
export type AddedLine = {
	kind: "added";
	text: string;
	targetLine: number;
	highlights: TextRange[];
};
export type PromptDiffLine = CommonLine | RemovedLine | AddedLine;

export type PromptDiffItem =
	| PromptDiffLine
	| { kind: "collapsed"; lines: CommonLine[] };

export type SystemPromptDiff =
	| { kind: "same" }
	| {
			kind: "changed";
			items: PromptDiffItem[];
			// The side whose text lacks the final newline the other one has.
			missingNewlineAtEnd: "base" | "target" | undefined;
	  };

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function splitLines(text: string): string[] {
	const lines = text.split("\n");
	if (text.endsWith("\n")) lines.pop();
	return lines;
}

function words(text: string): string[] {
	return Array.from(wordSegmenter.segment(text), (s) => s.segment);
}

function rangesByLine(lines: string[], ranges: TextRange[]): TextRange[][] {
	let offset = 0;
	return lines.map((line) => {
		const start = offset;
		const end = start + line.length;
		offset = end + 1;
		const result: TextRange[] = [];
		for (const range of ranges) {
			const s = Math.max(range.start, start) - start;
			const e = Math.min(range.end, end) - start;
			if (s >= e) continue;
			const last = result.at(-1);
			if (last !== undefined && last.end === s) last.end = e;
			else result.push({ start: s, end: e });
		}
		return result;
	});
}

// The changed words of a run of removed lines replaced by added lines, as
// ranges per line. Words come from Intl.Segmenter, so that text without
// spaces between words (such as Japanese) is still compared by word;
// whitespace and newlines are tokens of their own. (jsdiff's
// diffWordsWithSpace ignores its intlSegmenter option.)
function wordHighlights(
	removed: string[],
	added: string[],
): [TextRange[][], TextRange[][]] {
	const removedRanges: TextRange[] = [];
	const addedRanges: TextRange[] = [];
	let removedOffset = 0;
	let addedOffset = 0;
	for (const change of diffArrays(
		words(removed.join("\n")),
		words(added.join("\n")),
	)) {
		const length = change.value.join("").length;
		if (change.added) {
			addedRanges.push({ start: addedOffset, end: addedOffset + length });
			addedOffset += length;
		} else if (change.removed) {
			removedRanges.push({
				start: removedOffset,
				end: removedOffset + length,
			});
			removedOffset += length;
		} else {
			removedOffset += length;
			addedOffset += length;
		}
	}
	return [
		rangesByLine(removed, removedRanges),
		rangesByLine(added, addedRanges),
	];
}

function diffLinesOf(base: string, target: string): PromptDiffLine[] {
	const lines: PromptDiffLine[] = [];
	let baseLine = 1;
	let targetLine = 1;
	for (const change of diffLines(base, target, { ignoreNewlineAtEof: true })) {
		for (const text of splitLines(change.value)) {
			if (change.removed) {
				lines.push({ kind: "removed", text, baseLine, highlights: [] });
				baseLine++;
			} else if (change.added) {
				lines.push({ kind: "added", text, targetLine, highlights: [] });
				targetLine++;
			} else {
				lines.push({ kind: "common", text, baseLine, targetLine });
				baseLine++;
				targetLine++;
			}
		}
	}
	return lines;
}

function highlightReplacedRuns(lines: PromptDiffLine[]): void {
	let i = 0;
	while (i < lines.length) {
		const removed: RemovedLine[] = [];
		for (let line = lines[i]; line?.kind === "removed"; line = lines[++i]) {
			removed.push(line);
		}
		const added: AddedLine[] = [];
		for (let line = lines[i]; line?.kind === "added"; line = lines[++i]) {
			added.push(line);
		}
		if (removed.length > 0 && added.length > 0) {
			const [removedHighlights, addedHighlights] = wordHighlights(
				removed.map((line) => line.text),
				added.map((line) => line.text),
			);
			removed.forEach((line, index) => {
				line.highlights = removedHighlights[index] ?? [];
			});
			added.forEach((line, index) => {
				line.highlights = addedHighlights[index] ?? [];
			});
		}
		if (removed.length === 0 && added.length === 0) i++;
	}
}

function collapseFarLines(
	lines: PromptDiffLine[],
	changeAtEnd: boolean,
): PromptDiffItem[] {
	const changes = lines.flatMap((line, index) =>
		line.kind === "common" ? [] : [index],
	);
	if (changeAtEnd) changes.push(lines.length);
	const nearChange = (index: number) =>
		changes.some((change) => Math.abs(change - index) <= DIFF_CONTEXT_LINES);
	const items: PromptDiffItem[] = [];
	lines.forEach((line, index) => {
		if (line.kind !== "common" || nearChange(index)) {
			items.push(line);
			return;
		}
		const last = items.at(-1);
		if (last?.kind === "collapsed") last.lines.push(line);
		else items.push({ kind: "collapsed", lines: [line] });
	});
	return items;
}

// A line diff of two system prompts (an unset prompt counts as empty), with
// the changed words highlighted where removed lines are replaced by added
// lines.
export function systemPromptDiff(
	base: string | undefined,
	target: string | undefined,
): SystemPromptDiff {
	const baseText = base ?? "";
	const targetText = target ?? "";
	if (baseText === targetText) return { kind: "same" };
	const lines = diffLinesOf(baseText, targetText);
	highlightReplacedRuns(lines);
	const baseEndsWithNewline = baseText.endsWith("\n");
	const missingNewlineAtEnd =
		baseText === "" ||
		targetText === "" ||
		baseEndsWithNewline === targetText.endsWith("\n")
			? undefined
			: baseEndsWithNewline
				? "target"
				: "base";
	return {
		kind: "changed",
		items: collapseFarLines(lines, missingNewlineAtEnd !== undefined),
		missingNewlineAtEnd,
	};
}

// Splits a line's text at its highlight ranges, for rendering.
export function highlightSegments(
	text: string,
	highlights: readonly TextRange[],
): { text: string; highlight: boolean }[] {
	const segments: { text: string; highlight: boolean }[] = [];
	let offset = 0;
	for (const { start, end } of highlights) {
		if (start > offset) {
			segments.push({ text: text.slice(offset, start), highlight: false });
		}
		segments.push({ text: text.slice(start, end), highlight: true });
		offset = end;
	}
	if (offset < text.length) {
		segments.push({ text: text.slice(offset), highlight: false });
	}
	return segments;
}
