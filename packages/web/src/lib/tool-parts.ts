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
