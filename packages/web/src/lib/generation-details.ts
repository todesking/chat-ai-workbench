import type { GenerationSettings } from "@caw/core/settings";
import type { GenerationUsage } from "./api-types.ts";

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

const USAGE_FIELDS = [
	["inputTokens", "Input tokens"],
	["outputTokens", "Output tokens"],
	["reasoningTokens", "Reasoning tokens"],
	["cachedInputTokens", "Cached input tokens"],
	["totalTokens", "Total tokens"],
] as const;

export type UsageEntry = { key: string; label: string; value: number };

// The token counts that the provider reported, in display order.
export function usageEntries(usage: GenerationUsage | null): UsageEntry[] {
	if (usage === null) return [];
	return USAGE_FIELDS.flatMap(([key, label]) => {
		const value = usage[key];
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
): Pick<GenerationSettings, "params" | "providerOptions" | "extraBody"> {
	const { params, providerOptions, extraBody } = settings;
	return {
		...(params === undefined ? {} : { params }),
		...(providerOptions === undefined ? {} : { providerOptions }),
		...(extraBody === undefined ? {} : { extraBody }),
	};
}

export function prettyJson(value: unknown): string {
	if (typeof value === "string") {
		try {
			return JSON.stringify(JSON.parse(value), null, 2);
		} catch {
			return value;
		}
	}
	return JSON.stringify(value, null, 2);
}
