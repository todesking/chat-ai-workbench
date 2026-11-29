import { describe, expect, it } from "vitest";
import { filterModels, groupModels, modelLabel } from "./model-filter.ts";

const models = [
	{
		id: "anthropic/claude-sonnet-5",
		displayName: "Anthropic: Claude Sonnet 5",
	},
	{ id: "openai/gpt-5.6", displayName: "OpenAI: GPT-5.6" },
	{ id: "anthropic/claude-opus-5", displayName: "Anthropic: Claude Opus 5" },
	{ id: "local-model" },
	{ id: "openai/gpt-5.6-mini", displayName: "OpenAI: GPT-5.6 Mini" },
];

function ids(list: readonly { id: string }[]): string[] {
	return list.map((model) => model.id);
}

describe("filterModels", () => {
	it("keeps every model for an empty or blank query", () => {
		expect(filterModels(models, "")).toEqual(models);
		expect(filterModels(models, "   ")).toEqual(models);
	});

	it("matches part of the id", () => {
		expect(ids(filterModels(models, "local"))).toEqual(["local-model"]);
	});

	it("matches part of the display name", () => {
		expect(ids(filterModels(models, "Mini"))).toEqual(["openai/gpt-5.6-mini"]);
	});

	it("ignores case", () => {
		expect(ids(filterModels(models, "CLAUDE OPUS"))).toEqual([
			"anthropic/claude-opus-5",
		]);
		expect(ids(filterModels(models, "openai: gpt-5.6 mini"))).toEqual([
			"openai/gpt-5.6-mini",
		]);
	});

	it("keeps only the models containing every word, in either field", () => {
		expect(ids(filterModels(models, "claude sonnet"))).toEqual([
			"anthropic/claude-sonnet-5",
		]);
		expect(ids(filterModels(models, " gpt  mini "))).toEqual([
			"openai/gpt-5.6-mini",
		]);
		expect(filterModels(models, "gpt opus")).toEqual([]);
	});

	it("keeps the original order", () => {
		expect(ids(filterModels(models, "5"))).toEqual([
			"anthropic/claude-sonnet-5",
			"openai/gpt-5.6",
			"anthropic/claude-opus-5",
			"openai/gpt-5.6-mini",
		]);
	});
});

describe("groupModels", () => {
	it("groups by the part before the first slash, in order of first appearance", () => {
		const groups = groupModels([
			...models,
			{ id: "meta/llama/4" },
			{ id: "plain" },
		]);
		expect(groups.map((group) => [group.heading, ids(group.models)])).toEqual([
			["anthropic", ["anthropic/claude-sonnet-5", "anthropic/claude-opus-5"]],
			["openai", ["openai/gpt-5.6", "openai/gpt-5.6-mini"]],
			[undefined, ["local-model", "plain"]],
			["meta", ["meta/llama/4"]],
		]);
	});

	it("puts every model in one unheaded group when no id has a slash", () => {
		expect(groupModels([{ id: "a" }, { id: "b" }])).toEqual([
			{ heading: undefined, models: [{ id: "a" }, { id: "b" }] },
		]);
	});

	it("returns no groups for no models", () => {
		expect(groupModels([])).toEqual([]);
	});
});

describe("modelLabel", () => {
	it("hides a display name that repeats the id", () => {
		expect(modelLabel({ id: "gpt-5.6-sol", displayName: "gpt-5.6-sol" })).toBe(
			undefined,
		);
		expect(
			modelLabel({ id: "gpt-5.6-sol", displayName: " GPT-5.6-Sol " }),
		).toBe(undefined);
	});

	it("shows a display name that differs from the id", () => {
		expect(modelLabel({ id: "gpt-5.6-sol", displayName: "GPT 5.6 Sol" })).toBe(
			"GPT 5.6 Sol",
		);
	});

	it("shows nothing without a display name", () => {
		expect(modelLabel({ id: "a" })).toBe(undefined);
		expect(modelLabel({ id: "a", displayName: "  " })).toBe(undefined);
	});
});
