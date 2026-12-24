import type { ContentPart } from "../../api/types.ts";

export type ToolCallPart = Extract<ContentPart, { type: "tool-call" }>;
export type ToolResultPart = Extract<ContentPart, { type: "tool-result" }>;

// A reply's parts as displayed: tool calls are paired with their result, and
// results are not shown on their own. Results are looked up in `results`,
// by default the parts themselves.
export type DisplayItem =
	| { kind: "part"; part: ContentPart; index: number }
	| {
			kind: "tool";
			call: ToolCallPart;
			result: ToolResultPart | undefined;
			index: number;
	  };

export function displayItems(
	content: readonly ContentPart[],
	resultParts: readonly ContentPart[] = content,
): DisplayItem[] {
	const results = new Map<string, ToolResultPart>();
	for (const part of resultParts) {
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
		} else if (item.part.type === "source") {
			// Not shown on its own (see the citations of the text).
			continue;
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

export function activityErrorCount(
	items: readonly ActivityItem[],
	generating: boolean,
): number {
	return items.filter(
		(item) =>
			item.kind === "tool" && toolStatus(item.result, generating) === "error",
	).length;
}

export type ToolSummary = {
	title: string | null;
	url: string | null;
	// A short note shown after the title, such as a result count.
	detail: string | null;
	// Whether the result came from the tool's cache (`output.cached`).
	cached: boolean;
	fetchedAt: string | null;
	// For a page `web_fetch` got through Kagi Extract after the direct fetch
	// failed (`output.source`), what happened, e.g. "Direct fetch failed
	// (http_error, 403); fetched through Kagi Extract".
	kagiExtract: string | null;
};

function member(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function stringMember(value: unknown, key: string): string | null {
	const found = member(value, key);
	return typeof found === "string" && found !== "" ? found : null;
}

function numberMember(value: unknown, key: string): number | null {
	const found = member(value, key);
	return typeof found === "number" && Number.isFinite(found) ? found : null;
}

type SummaryText = Pick<ToolSummary, "title" | "url" | "detail"> &
	Partial<Pick<ToolSummary, "kagiExtract">>;

function formatCount(value: number): string {
	return value.toLocaleString("en-US");
}

function resultCount(count: number): string {
	return `${count} ${count === 1 ? "result" : "results"}`;
}

// The range of the text read, for calls that did not read it whole (the
// `offset` input and the `nextOffset` / `totalChars` output of `web_fetch` and
// `read_project_document`).
function textRange(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): string | null {
	const offset = numberMember(call.input, "offset") ?? 0;
	if (result === undefined) {
		return offset > 0 ? `from char ${formatCount(offset)}` : null;
	}
	if (result.isError) return null;
	const output = result.output;
	const totalChars = numberMember(output, "totalChars");
	const nextOffset = numberMember(output, "nextOffset");
	if (totalChars === null || (offset === 0 && nextOffset === null)) {
		return null;
	}
	const end = nextOffset ?? totalChars;
	return `chars ${formatCount(offset)}–${formatCount(end)} of ${formatCount(totalChars)}`;
}

function webFetchSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): SummaryText {
	const output = result?.output;
	return {
		title: stringMember(output, "title"),
		url: stringMember(output, "finalUrl") ?? stringMember(call.input, "url"),
		detail: textRange(call, result),
		kagiExtract: kagiExtractNote(output),
	};
}

function kagiExtractNote(output: unknown): string | null {
	if (member(output, "source") !== "kagi_extract") return null;
	const from = member(output, "fallbackFrom");
	const error = stringMember(from, "error");
	if (error === null) return "Fetched through Kagi Extract";
	const status = numberMember(from, "status");
	const reason = status === null ? error : `${error}, ${status}`;
	return `Direct fetch failed (${reason}); fetched through Kagi Extract`;
}

function kagiSearchSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): SummaryText {
	const query = stringMember(call.input, "query");
	return {
		title: query === null ? null : `Search: ${query}`,
		url: null,
		detail: kagiSearchDetail(call, result),
	};
}

// The result count, or the range returned for a call that did not start at
// the first result or left more to read.
function kagiSearchDetail(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): string | null {
	if (result === undefined || result.isError) return null;
	const count = numberMember(result.output, "results");
	if (count === null) return null;
	const offset = numberMember(call.input, "offset") ?? 0;
	const nextOffset = numberMember(result.output, "nextOffset");
	if (offset > 0 || nextOffset !== null) {
		if (count === 0) return "no more results";
		return `results ${formatCount(offset + 1)}–${formatCount(offset + count)}`;
	}
	return resultCount(count);
}

function searchProjectDocumentsSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): SummaryText {
	const query = stringMember(call.input, "query");
	const results = member(result?.output, "results");
	const count =
		result === undefined || result.isError || !Array.isArray(results)
			? null
			: results.length;
	return {
		title: query === null ? null : `Search: ${query}`,
		url: null,
		detail: count === null ? null : resultCount(count),
	};
}

// The document's name comes with the result; until then (and for a call that
// failed before reading it) the call's document ID stands for it.
function readProjectDocumentSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): SummaryText {
	return {
		title:
			stringMember(result?.output, "name") ??
			stringMember(call.input, "documentId"),
		url: null,
		detail: textRange(call, result),
	};
}

// Of the search the provider runs, whose input is empty: what was done is only
// known from the result, and stays unknown when the reply ended without it.
function webSearchSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
	generating: boolean,
): SummaryText {
	const summary = { title: null, url: null, detail: null };
	if (!call.providerExecuted) return summary;
	if (result === undefined) {
		return generating ? { ...summary, title: "Searching the web" } : summary;
	}
	const action = member(result.output, "action");
	const url = stringMember(action, "url");
	switch (member(action, "type")) {
		case "search": {
			const query = searchQuery(action);
			if (query === null) return summary;
			const sources = webSearchSources(call, result);
			return {
				...summary,
				title: `Search: ${query}`,
				detail: sources === null ? null : resultCount(sources.length),
			};
		}
		case "openPage":
			return url === null ? summary : { ...summary, title: `Open: ${url}` };
		case "findInPage": {
			const pattern = stringMember(action, "pattern");
			return {
				...summary,
				title: pattern === null ? null : `Find: ${pattern}`,
				url,
			};
		}
		default:
			return summary;
	}
}

function searchQuery(action: unknown): string | null {
	const queries = member(action, "queries");
	const texts = Array.isArray(queries)
		? queries.filter((query) => typeof query === "string" && query !== "")
		: [];
	return texts.length > 0 ? texts.join(", ") : stringMember(action, "query");
}

// The URLs a search of the provider found, which the reply does not
// necessarily cite; null when they were not recorded.
export function webSearchSources(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
): string[] | null {
	if (call.toolName !== "web_search" || !call.providerExecuted) return null;
	const sources = member(result?.output, "sources");
	if (!Array.isArray(sources)) return null;
	return sources.flatMap((source) => stringMember(source, "url") ?? []);
}

export function isHttpUrl(url: string): boolean {
	return /^https?:\/\//i.test(url);
}

const SUMMARIES = new Map<
	string,
	(
		call: ToolCallPart,
		result: ToolResultPart | undefined,
		generating: boolean,
	) => SummaryText
>([
	["web_search", webSearchSummary],
	["web_fetch", webFetchSummary],
	["kagi_search", kagiSearchSummary],
	["search_project_documents", searchProjectDocumentsSummary],
	["read_project_document", readProjectDocumentSummary],
]);

// What a collapsed tool call shows next to the tool's name (null for tools
// without a summary). `generating` tells whether the reply is still being
// written.
export function toolSummary(
	call: ToolCallPart,
	result: ToolResultPart | undefined,
	generating = false,
): ToolSummary | null {
	const summarize = SUMMARIES.get(call.toolName);
	if (summarize === undefined) return null;
	const text = summarize(call, result, generating);
	if (text.title === null && text.url === null) return null;
	const output = result?.output;
	return {
		...text,
		cached: member(output, "cached") === true,
		fetchedAt: stringMember(output, "fetchedAt"),
		kagiExtract: text.kagiExtract ?? null,
	};
}

// Whether a body's media type (parameters such as `charset` allowed) is
// Markdown, which is rendered instead of shown as plain text.
export function isMarkdownMediaType(mediaType: string): boolean {
	return mediaType.split(";")[0]?.trim().toLowerCase() === "text/markdown";
}
