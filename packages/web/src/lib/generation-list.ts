import type {
	GenerationListQuery,
	GenerationSummary,
	GenerationUsage,
} from "./api-types.ts";

export type GenerationPurpose = GenerationSummary["purpose"];
export type GenerationStatus = GenerationSummary["status"];

export const GENERATION_PURPOSES = [
	"reply",
	"title",
] as const satisfies readonly GenerationPurpose[];

export const GENERATION_STATUSES = [
	"running",
	"complete",
	"error",
	"aborted",
] as const satisfies readonly GenerationStatus[];

// The filters of the generation list, kept in the URL.
export type GenerationListSearch = {
	conversationId?: string;
	purpose?: GenerationPurpose;
	status?: GenerationStatus;
	provider?: string;
	model?: string;
	includeDeleted?: true;
};

export const GENERATION_PAGE_SIZE = 50;

// How often the list is fetched again while it shows a running generation.
export const LIST_REFETCH_MS = 3000;

function text(value: unknown): string | undefined {
	if (typeof value === "string" && value !== "") return value;
	// The router parses numeric-looking values as numbers.
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return undefined;
}

function oneOf<T extends string>(
	values: readonly T[],
	value: unknown,
): T | undefined {
	return values.find((candidate) => candidate === value);
}

// Invalid values are dropped rather than rejected.
export function validateGenerationListSearch(
	search: Record<string, unknown>,
): GenerationListSearch {
	const result: GenerationListSearch = {};
	const conversationId = text(search.conversationId);
	if (conversationId !== undefined) result.conversationId = conversationId;
	const purpose = oneOf(GENERATION_PURPOSES, search.purpose);
	if (purpose !== undefined) result.purpose = purpose;
	const status = oneOf(GENERATION_STATUSES, search.status);
	if (status !== undefined) result.status = status;
	const provider = text(search.provider);
	if (provider !== undefined) result.provider = provider;
	const model = text(search.model);
	if (model !== undefined) result.model = model;
	if (search.includeDeleted === true || search.includeDeleted === "true") {
		result.includeDeleted = true;
	}
	return result;
}

// undefined (or false) removes a filter.
export type GenerationListChange = {
	[K in keyof GenerationListSearch]?: GenerationListSearch[K] | false;
};

export function updateGenerationListSearch(
	search: GenerationListSearch,
	change: GenerationListChange,
): GenerationListSearch {
	const merged: Record<string, unknown> = { ...search };
	for (const [key, value] of Object.entries(change)) {
		if (value === undefined || value === false) delete merged[key];
		else merged[key] = value;
	}
	return validateGenerationListSearch(merged);
}

// "" requests the first page.
export function generationListParams(
	search: GenerationListSearch,
	cursor: string,
): GenerationListQuery {
	const { includeDeleted, ...filters } = search;
	return {
		...filters,
		limit: String(GENERATION_PAGE_SIZE),
		...(includeDeleted === true ? { includeDeleted: "true" } : {}),
		...(cursor === "" ? {} : { cursor }),
	};
}

export function hasRunningGeneration(
	pages: readonly { items: readonly { status: string }[] }[] | undefined,
): boolean {
	return (
		pages?.some((page) =>
			page.items.some((item) => item.status === "running"),
		) ?? false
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
