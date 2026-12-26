import type { GenerationSettings } from "@caw/shared";
import type { GenerationUsage, LlmCall, ToolRun } from "../../api/types.ts";
import { generationSteps } from "./generation-steps.ts";

// How often a running generation's snapshot is fetched again.
export const RUNNING_REFETCH_MS = 2000;

export function refetchIntervalFor(
	generation: { status: string } | undefined,
): number | false {
	return generation?.status === "running" ? RUNNING_REFETCH_MS : false;
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
	const totalSeconds = Math.round(ms / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes} min ${seconds} s`;
}

// "running" while the span has not finished.
export function formatElapsed(
	startedAt: number,
	finishedAt: number | null | undefined,
): string {
	if (finishedAt === null || finishedAt === undefined) return "running";
	return formatDuration(finishedAt - startedAt);
}

export function formatTimestamp(ms: number): string {
	return new Date(ms).toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
}

// Longer ago than this, a day needs its year.
const YEARLESS_MS = 180 * 86_400_000;

// For lists: the day and the time to the minute, or the date alone when that
// is long ago.
export function formatShortTimestamp(ms: number, now = Date.now()): string {
	return new Date(ms).toLocaleString(
		undefined,
		Math.abs(now - ms) <= YEARLESS_MS
			? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
			: { year: "numeric", month: "short", day: "numeric" },
	);
}

// "input / output", or empty when the provider reported neither.
export function formatTokens(usage: GenerationUsage | null): string {
	const input = usage?.inputTokens;
	const output = usage?.outputTokens;
	if (input === undefined && output === undefined) return "";
	const show = (value: number | undefined) =>
		value === undefined ? "-" : value.toLocaleString();
	return `${show(input)} / ${show(output)}`;
}

// In display order; a new count fails the type check here until it is listed.
const USAGE_FIELDS = {
	inputTokens: "Input tokens",
	outputTokens: "Output tokens",
	reasoningTokens: "Reasoning tokens",
	cachedInputTokens: "Cached input tokens",
	cacheWriteInputTokens: "Cache write input tokens",
	totalTokens: "Total tokens",
} as const satisfies Record<keyof GenerationUsage, string>;

export type UsageEntry = { key: string; label: string; value: number };

// The token counts that the provider reported, in display order.
export function usageEntries(usage: GenerationUsage | null): UsageEntry[] {
	if (usage === null) return [];
	const counts: Partial<Record<string, number>> = usage;
	return Object.entries(USAGE_FIELDS).flatMap(([key, label]) => {
		const value = counts[key];
		return typeof value === "number" ? [{ key, label, value }] : [];
	});
}

// Opens the branch holding the reply, or just the conversation.
export function conversationLink(generation: {
	conversationId: string;
	messageId: string | null;
}): { conversationId: string; search: { m?: string } } {
	return {
		conversationId: generation.conversationId,
		search: generation.messageId === null ? {} : { m: generation.messageId },
	};
}

export function presetLabel(
	presetId: string | null,
	presets: readonly { id: string; name: string }[] | undefined,
): string | null {
	if (presetId === null) return null;
	return presets?.find((preset) => preset.id === presetId)?.name ?? presetId;
}

// The settings shown in the overview; the system prompt is in the input tab
// and the provider and model are shown on their own.
export function displayedSettings(
	settings: GenerationSettings,
): Omit<GenerationSettings, "provider" | "model" | "presetId" | "system"> {
	const { provider, model, presetId, system, ...rest } = settings;
	return rest;
}

export type StepToolRun = {
	key: string;
	name: string;
	isError: boolean;
	duration: string;
};

// A row of the step table: the URL prefetch (the tool runs without an LLM
// call) or an LLM call with the tool runs it asked for.
export type StepRow =
	| {
			kind: "prefetch";
			number: number;
			started: string;
			duration: string;
			tools: StepToolRun[];
	  }
	| {
			kind: "llm";
			number: number;
			started: string;
			duration: string;
			finishReason: string;
			tokens: string;
			attempts: number;
			tools: StepToolRun[];
	  };

function formatCount(value: number | undefined): string {
	return value === undefined ? "-" : value.toLocaleString();
}

// Input and output tokens as "input / output".
export function stepTokens(usage: LlmCall["usage"]): string {
	if (usage === null) return "-";
	return `${formatCount(usage.inputTokens)} / ${formatCount(usage.outputTokens)}`;
}

// When a step whose parts end at `ends` ended: with its last part, or with
// the generation when one of them never ended (null while it runs).
function stepEnd(
	ends: readonly (number | null)[],
	generationFinishedAt: number | null,
): number | null {
	let result: number | null = null;
	for (const end of ends) {
		if (end === null) return generationFinishedAt;
		if (result === null || end > result) result = end;
	}
	return result;
}

function toolRows(runs: readonly ToolRun[]): StepToolRun[] {
	return runs.map((run, index) => ({
		key: `${index}:${run.toolCallId}`,
		name: run.toolName,
		isError: run.isError === true,
		duration: formatElapsed(run.startedAt, run.finishedAt),
	}));
}

// The rows of the step table (one per step of `generationSteps`), or null
// when there is nothing to tabulate: the generation made at most one step.
export function stepRows(generation: {
	startedAt: number;
	finishedAt: number | null;
	llmCalls: readonly LlmCall[];
	toolRuns: readonly ToolRun[];
}): StepRow[] | null {
	const offset = (at: number) =>
		`+${formatDuration(at - generation.startedAt)}`;
	const rows = generationSteps(generation).map((step): StepRow => {
		if (step.kind === "prefetch") {
			const startedAt = step.toolRuns[0].startedAt;
			return {
				kind: "prefetch",
				number: step.number,
				started: offset(startedAt),
				duration: formatElapsed(
					startedAt,
					stepEnd(
						step.toolRuns.map((run) => run.finishedAt),
						generation.finishedAt,
					),
				),
				tools: toolRows(step.toolRuns),
			};
		}
		const call = step.llmCall;
		return {
			kind: "llm",
			number: step.number,
			started: offset(call.startedAt),
			duration: formatElapsed(
				call.startedAt,
				call.finishedAt === null
					? null
					: stepEnd(
							[call.finishedAt, ...step.toolRuns.map((run) => run.finishedAt)],
							generation.finishedAt,
						),
			),
			finishReason: call.finishReason ?? "-",
			tokens: stepTokens(call.usage),
			attempts: call.attempts.length,
			tools: toolRows(step.toolRuns),
		};
	});
	return rows.length < 2 ? null : rows;
}

export type ToolOptionsRow = {
	name: string;
	// Each option with its value as JSON.
	options: { key: string; value: string }[];
};

// The options each enabled tool ran with, or null when the generation did not
// record them.
export function toolOptionsRows(
	toolOptions: Readonly<
		Record<string, Readonly<Record<string, unknown>>>
	> | null,
): ToolOptionsRow[] | null {
	if (toolOptions === null) return null;
	return Object.entries(toolOptions).map(([name, options]) => ({
		name,
		options: Object.entries(options).map(([key, value]) => ({
			key,
			value: JSON.stringify(value),
		})),
	}));
}

export type PrefetchFailure = { url: string; code: string; message: string };

// The failed URLs of a `prefetch_failed` error, when its details have them.
export function prefetchFailures(
	error: { code: string; details?: unknown } | null,
): PrefetchFailure[] | null {
	if (error?.code !== "prefetch_failed") return null;
	const details: unknown = error.details;
	if (typeof details !== "object" || details === null) return null;
	if (!("failures" in details) || !Array.isArray(details.failures)) return null;
	const failures = details.failures.flatMap((item: unknown) =>
		typeof item === "object" &&
		item !== null &&
		"url" in item &&
		typeof item.url === "string" &&
		"code" in item &&
		typeof item.code === "string"
			? [
					{
						url: item.url,
						code: item.code,
						message:
							"message" in item && typeof item.message === "string"
								? item.message
								: "",
					},
				]
			: [],
	);
	return failures.length === 0 ? null : failures;
}
