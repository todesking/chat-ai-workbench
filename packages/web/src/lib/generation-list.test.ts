import { describe, expect, it } from "vitest";
import {
	formatTokens,
	GENERATION_PAGE_SIZE,
	generationListParams,
	hasRunningGeneration,
	updateGenerationListSearch,
	validateGenerationListSearch,
} from "./generation-list.ts";

describe("validateGenerationListSearch", () => {
	it("keeps valid filters", () => {
		expect(
			validateGenerationListSearch({
				conversationId: "c1",
				purpose: "title",
				status: "error",
				provider: "openai",
				model: "gpt-x",
				includeDeleted: true,
			}),
		).toEqual({
			conversationId: "c1",
			purpose: "title",
			status: "error",
			provider: "openai",
			model: "gpt-x",
			includeDeleted: true,
		});
	});

	it("drops invalid values", () => {
		expect(
			validateGenerationListSearch({
				conversationId: "",
				purpose: "summary",
				status: "done",
				provider: { name: "x" },
				model: null,
				includeDeleted: "yes",
				other: "x",
			}),
		).toEqual({});
		expect(validateGenerationListSearch({})).toEqual({});
	});

	it("drops includeDeleted unless it is true", () => {
		expect(validateGenerationListSearch({ includeDeleted: false })).toEqual({});
		expect(validateGenerationListSearch({ includeDeleted: "true" })).toEqual({
			includeDeleted: true,
		});
	});

	it("turns numbers parsed by the router back into strings", () => {
		expect(validateGenerationListSearch({ model: 4, provider: 1.5 })).toEqual({
			model: "4",
			provider: "1.5",
		});
	});
});

describe("updateGenerationListSearch", () => {
	it("sets and removes filters", () => {
		const search = { model: "m", purpose: "reply" as const };
		expect(
			updateGenerationListSearch(search, {
				model: undefined,
				status: "running",
				includeDeleted: true,
			}),
		).toEqual({ purpose: "reply", status: "running", includeDeleted: true });
		expect(
			updateGenerationListSearch(
				{ includeDeleted: true },
				{ includeDeleted: false },
			),
		).toEqual({});
	});
});

describe("generationListParams", () => {
	it("builds the API query", () => {
		expect(generationListParams({}, "")).toEqual({
			limit: String(GENERATION_PAGE_SIZE),
		});
		expect(
			generationListParams(
				{ conversationId: "c1", status: "error", includeDeleted: true },
				"next",
			),
		).toEqual({
			conversationId: "c1",
			status: "error",
			includeDeleted: "true",
			limit: String(GENERATION_PAGE_SIZE),
			cursor: "next",
		});
	});
});

describe("hasRunningGeneration", () => {
	it("looks for a running item on any page", () => {
		expect(hasRunningGeneration(undefined)).toBe(false);
		expect(hasRunningGeneration([{ items: [{ status: "complete" }] }])).toBe(
			false,
		);
		expect(
			hasRunningGeneration([
				{ items: [{ status: "complete" }] },
				{ items: [{ status: "running" }] },
			]),
		).toBe(true);
	});
});

describe("formatTokens", () => {
	it("shows input and output tokens", () => {
		expect(formatTokens(null)).toBe("");
		expect(formatTokens({ totalTokens: 5 })).toBe("");
		expect(formatTokens({ inputTokens: 1200, outputTokens: 30 })).toBe(
			`${(1200).toLocaleString()} / 30`,
		);
		expect(formatTokens({ outputTokens: 30 })).toBe("- / 30");
	});
});
