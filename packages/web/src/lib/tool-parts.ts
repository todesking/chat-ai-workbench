import type { ContentPart } from "./api-types.ts";

export type ToolCallPart = Extract<ContentPart, { type: "tool-call" }>;
export type ToolResultPart = Extract<ContentPart, { type: "tool-result" }>;

// A reply's parts as displayed: tool calls are paired with their result, and
// results are not shown on their own.
export type DisplayItem =
	| { kind: "part"; part: ContentPart; index: number }
	| {
			kind: "tool";
			call: ToolCallPart;
			result: ToolResultPart | undefined;
			index: number;
	  };

export function displayItems(content: readonly ContentPart[]): DisplayItem[] {
	const results = new Map<string, ToolResultPart>();
	for (const part of content) {
		if (part.type === "tool-result" && !results.has(part.toolCallId)) {
			results.set(part.toolCallId, part);
		}
	}
	return content.flatMap((part, index): DisplayItem[] => {
		if (part.type === "tool-result") return [];
		if (part.type === "tool-call") {
			return [
				{
					kind: "tool",
					call: part,
					result: results.get(part.toolCallId),
					index,
				},
			];
		}
		return [{ kind: "part", part, index }];
	});
}

export type ToolStatus = "running" | "error" | "aborted" | "complete";

// `generating` tells whether the reply is still being written.
export function toolStatus(
	result: ToolResultPart | undefined,
	generating: boolean,
): ToolStatus {
	if (result === undefined) return generating ? "running" : "aborted";
	return result.isError ? "error" : "complete";
}

export type ReasoningPart = Extract<ContentPart, { type: "reasoning" }>;

export type ActivityItem =
	| { kind: "reasoning"; part: ReasoningPart; index: number }
	| Extract<DisplayItem, { kind: "tool" }>;

// `index` is the position of the group's first part, stable while streaming
// since parts are only appended.
export type DisplayGroup =
	| { kind: "part"; part: ContentPart; index: number }
	| { kind: "activity"; items: ActivityItem[]; index: number };

// Runs of consecutive reasoning parts and tool calls become one activity
// group; text and file parts stand on their own and separate the groups.
export function displayGroups(items: readonly DisplayItem[]): DisplayGroup[] {
	const groups: DisplayGroup[] = [];
	let current: ActivityItem[] | null = null;
	for (const item of items) {
		let activity: ActivityItem;
		if (item.kind === "tool") {
			activity = item;
		} else if (item.part.type === "reasoning") {
			activity = { kind: "reasoning", part: item.part, index: item.index };
		} else {
			current = null;
			groups.push(item);
			continue;
		}
		if (current === null) {
			current = [];
			groups.push({ kind: "activity", items: current, index: item.index });
		}
		current.push(activity);
	}
	return groups;
}

// "Reasoning" if there is any, then the tools with their call counts, in
// order of first appearance.
export function activitySummary(items: readonly ActivityItem[]): string {
	// Keyed apart from tool names so that a tool called "Reasoning" is counted.
	const counts = new Map<string | null, number>();
	for (const item of items) {
		const key = item.kind === "reasoning" ? null : item.call.toolName;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return [...counts]
		.map(([name, count]) => {
			if (name === null) return "Reasoning";
			return count === 1 ? name : `${name} ×${count}`;
		})
		.join(" · ");
}

const STATUS_PRIORITY: readonly ToolStatus[] = ["running", "error", "aborted"];

// The tool status that most needs attention, or null when every call is
// complete (or there are none).
export function activityStatus(
	items: readonly ActivityItem[],
	generating: boolean,
): ToolStatus | null {
	const statuses = new Set(
		items.flatMap((item) =>
			item.kind === "tool" ? [toolStatus(item.result, generating)] : [],
		),
	);
	return STATUS_PRIORITY.find((status) => statuses.has(status)) ?? null;
}

export type ToolSummary = {
	title: string | null;
	url: string | null;
	cached: boolean;
	fetchedAt: string | null;
};

function stringMember(value: unknown, key: string): string | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const member: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
	return typeof member === "string" && member !== "" ? member : null;
}

function booleanMember(value: unknown, key: string): boolean {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	return Object.getOwnPropertyDescriptor(value, key)?.value === true;
}

function webFetchSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): ToolSummary {
	const output = result?.output;
	return {
		title: stringMember(output, "title"),
		url: stringMember(output, "finalUrl") ?? stringMember(call.input, "url"),
		cached: booleanMember(output, "cached"),
		fetchedAt: stringMember(output, "fetchedAt"),
	};
}

const SUMMARIES = new Map<
	string,
	(call: ToolCallPart, result: ToolResultPart | undefined) => ToolSummary
>([["web_fetch", webFetchSummary]]);

// What a collapsed tool call shows next to the tool's name (null for tools
// without a summary).
export function toolSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): ToolSummary | null {
	const summarize = SUMMARIES.get(call.toolName);
	if (summarize === undefined) return null;
	const summary = summarize(call, result);
	return summary.title === null && summary.url === null ? null : summary;
}

export function blobUrl(hash: string): string {
	return `/api/blobs/${encodeURIComponent(hash)}`;
}
