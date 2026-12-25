import { type GenerationSettings, getPresetStatus } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	DIFF_CONTEXT_LINES,
	formatSettingsValue,
	highlightSegments,
	type PromptDiffLine,
	type SystemPromptDiff,
	settingsDiffRows,
	systemPromptDiff,
} from "./settings-diff.ts";

const base: GenerationSettings = {
	provider: "openai",
	model: "gpt-5",
	presetId: "p1",
	system: "Be brief.",
	params: { temperature: 0.5 },
	tools: { web_fetch: {} },
};

describe("settingsDiffRows", () => {
	it("is empty when nothing differs", () => {
		expect(
			settingsDiffRows(base, structuredClone(base), { comparePresetId: true }),
		).toEqual([]);
	});

	it("treats members set to undefined as unset", () => {
		expect(
			settingsDiffRows(
				base,
				{ ...base, params: { temperature: 0.5, topP: undefined } },
				{ comparePresetId: true },
			),
		).toEqual([]);
	});

	it("tells added, removed and changed values apart", () => {
		expect(
			settingsDiffRows(
				base,
				{
					...base,
					model: "gpt-5-mini",
					params: { topP: 0.9 },
					maxSteps: 4,
				},
				{ comparePresetId: true },
			),
		).toEqual([
			{
				key: "model",
				base: "gpt-5",
				target: "gpt-5-mini",
				kind: "changed",
			},
			{
				key: "params.temperature",
				base: 0.5,
				target: undefined,
				kind: "removed",
			},
			{ key: "params.topP", base: undefined, target: 0.9, kind: "added" },
			{ key: "maxSteps", base: undefined, target: 4, kind: "added" },
		]);
	});

	it.each(["compactThreshold", "elideToolResultsThreshold"] as const)(
		"shows %s",
		(key) => {
			const threshold = (value: number) => ({ ...base, [key]: value });
			const row = (from: GenerationSettings, to: GenerationSettings) =>
				settingsDiffRows(from, to, { comparePresetId: true });
			expect(row(base, threshold(5000))).toEqual([
				{ key, base: undefined, target: 5000, kind: "added" },
			]);
			expect(row(threshold(5000), threshold(9000))).toEqual([
				{ key, base: 5000, target: 9000, kind: "changed" },
			]);
			expect(row(threshold(5000), base)).toEqual([
				{ key, base: 5000, target: undefined, kind: "removed" },
			]);
		},
	);

	it("orders the rows by section and the map keys alphabetically", () => {
		const rows = settingsDiffRows(
			{ provider: "a", model: "m" },
			{
				provider: "b",
				model: "n",
				presetId: "p",
				maxSteps: 2,
				tools: { web_fetch: {}, kagi_search: {} },
				extraBody: { z: 1, a: 2 },
				providerOptions: { openai: { x: 1 }, anthropic: { y: 2 } },
				params: { topP: 1, seed: 3, temperature: 0 },
			},
			{ comparePresetId: true },
		);
		expect(rows.map((row) => row.key)).toEqual([
			"provider",
			"model",
			"presetId",
			"params.seed",
			"params.temperature",
			"params.topP",
			"providerOptions.anthropic",
			"providerOptions.openai",
			"extraBody.a",
			"extraBody.z",
			"tools.kagi_search",
			"tools.web_fetch",
			"maxSteps",
		]);
	});

	it("compares presetId only when asked", () => {
		const target = { ...base, presetId: "p2" };
		expect(settingsDiffRows(base, target, { comparePresetId: true })).toEqual([
			{ key: "presetId", base: "p1", target: "p2", kind: "changed" },
		]);
		expect(settingsDiffRows(base, target, { comparePresetId: false })).toEqual(
			[],
		);
	});

	it("leaves out the target's presetId when comparing with a preset", () => {
		const { presetId: _, ...preset } = base;
		expect(settingsDiffRows(preset, base, { comparePresetId: false })).toEqual(
			[],
		);
		expect(settingsDiffRows(preset, base, { comparePresetId: true })).toEqual([
			{ key: "presetId", base: undefined, target: "p1", kind: "added" },
		]);
	});

	it("shows adding and removing a tool without options", () => {
		expect(
			settingsDiffRows(
				base,
				{ ...base, tools: { kagi_search: {} } },
				{ comparePresetId: true },
			),
		).toEqual([
			{
				key: "tools.kagi_search",
				base: undefined,
				target: {},
				kind: "added",
			},
			{
				key: "tools.web_fetch",
				base: {},
				target: undefined,
				kind: "removed",
			},
		]);
	});

	it("makes one row per provider for provider options", () => {
		expect(
			settingsDiffRows(
				{
					...base,
					providerOptions: {
						openai: { reasoningSummary: "auto", store: false },
						anthropic: { a: 1 },
					},
				},
				{
					...base,
					providerOptions: {
						openai: { reasoningSummary: "detailed", store: false },
						anthropic: { a: 1 },
					},
				},
				{ comparePresetId: true },
			),
		).toEqual([
			{
				key: "providerOptions.openai",
				base: { reasoningSummary: "auto", store: false },
				target: { reasoningSummary: "detailed", store: false },
				kind: "changed",
			},
		]);
	});

	it("compares prefetchUrls by key", () => {
		const withPrefetch = {
			...base,
			prefetchUrls: { onError: "fail", maxUrls: 5 },
		} satisfies GenerationSettings;
		const options = { comparePresetId: true };
		expect(settingsDiffRows(withPrefetch, base, options)).toEqual([
			{
				key: "prefetchUrls.maxUrls",
				base: 5,
				target: undefined,
				kind: "removed",
			},
			{
				key: "prefetchUrls.onError",
				base: "fail",
				target: undefined,
				kind: "removed",
			},
		]);
		expect(
			settingsDiffRows(
				withPrefetch,
				{ ...withPrefetch, prefetchUrls: { onError: "fail", maxUrls: 2 } },
				options,
			),
		).toEqual([
			{
				key: "prefetchUrls.maxUrls",
				base: 5,
				target: 2,
				kind: "changed",
			},
		]);
		expect(
			settingsDiffRows(base, withPrefetch, options).map((r) => r.kind),
		).toEqual(["added", "added"]);
	});

	it("leaves the system prompt out", () => {
		expect(
			settingsDiffRows(
				base,
				{ ...base, system: "Be verbose." },
				{ comparePresetId: true },
			),
		).toEqual([]);
		const { system: _, ...withoutSystem } = base;
		expect(
			settingsDiffRows(base, withoutSystem, { comparePresetId: true }),
		).toEqual([]);
	});
});

describe("modified settings always show a difference", () => {
	const variants: GenerationSettings[] = [
		{ ...base, provider: "other" },
		{ ...base, model: "other" },
		{ ...base, system: "Other." },
		{ ...base, params: { temperature: 0.9 } },
		{ ...base, providerOptions: { openai: { store: false } } },
		{ ...base, extraBody: { a: 1 } },
		{ ...base, tools: { web_fetch: { maxChars: 10 } } },
		{ ...base, maxSteps: 3 },
		{ ...base, compactThreshold: 5000 },
		{ ...base, elideToolResultsThreshold: 5000 },
		{ ...base, prefetchUrls: { onError: "continue" } },
	];

	it.each(variants.map((v) => [JSON.stringify(v), v] as const))(
		"%s",
		(_, changed) => {
			const { presetId, ...presetSettings } = base;
			const preset = {
				id: presetId ?? "",
				name: "P",
				settings: presetSettings,
			};
			expect(getPresetStatus(changed, [preset]).kind).toBe("modified");
			const rows = settingsDiffRows(presetSettings, changed, {
				comparePresetId: false,
			});
			const prompt = systemPromptDiff(presetSettings.system, changed.system);
			expect(rows.length > 0 || prompt.kind !== "same").toBe(true);
		},
	);
});

describe("formatSettingsValue", () => {
	it("shows unset values as Unset and others as one-line JSON", () => {
		expect(formatSettingsValue(undefined)).toBe("Unset");
		expect(formatSettingsValue("gpt-5")).toBe('"gpt-5"');
		expect(formatSettingsValue(null)).toBe("null");
		expect(formatSettingsValue({ a: [1, "b"], c: {} })).toBe(
			'{"a":[1,"b"],"c":{}}',
		);
	});
});

function show(diff: SystemPromptDiff): string[] {
	if (diff.kind === "same") return ["(same)"];
	const marked = (line: PromptDiffLine) =>
		line.kind === "common"
			? line.text
			: highlightSegments(line.text, line.highlights)
					.map((s) => (s.highlight ? `[${s.text}]` : s.text))
					.join("");
	const prefix = { common: "  ", removed: "- ", added: "+ " };
	return diff.items.map((item) =>
		item.kind === "collapsed"
			? `(${item.lines.length} lines: ${item.lines.map((l) => l.text).join(",")})`
			: `${prefix[item.kind]}${marked(item)}`,
	);
}

describe("systemPromptDiff", () => {
	it("tells when the prompts are the same", () => {
		expect(systemPromptDiff("Be brief.", "Be brief.")).toEqual({
			kind: "same",
		});
		expect(systemPromptDiff(undefined, undefined)).toEqual({ kind: "same" });
		expect(systemPromptDiff(undefined, "")).toEqual({ kind: "same" });
	});

	it("treats an unset prompt as empty", () => {
		expect(show(systemPromptDiff(undefined, "a\nb"))).toEqual(["+ a", "+ b"]);
		expect(show(systemPromptDiff("a\nb\n", undefined))).toEqual(["- a", "- b"]);
	});

	it("numbers the lines of each side", () => {
		expect(systemPromptDiff("a\nb\nc", "a\nx\nc")).toEqual({
			kind: "changed",
			items: [
				{ kind: "common", text: "a", baseLine: 1, targetLine: 1 },
				{
					kind: "removed",
					text: "b",
					baseLine: 2,
					highlights: [{ start: 0, end: 1 }],
				},
				{
					kind: "added",
					text: "x",
					targetLine: 2,
					highlights: [{ start: 0, end: 1 }],
				},
				{ kind: "common", text: "c", baseLine: 3, targetLine: 3 },
			],
			missingNewlineAtEnd: undefined,
		});
	});

	it("highlights the changed words of a changed line", () => {
		expect(
			show(
				systemPromptDiff(
					"You are a helpful assistant.",
					"You are a concise assistant.",
				),
			),
		).toEqual([
			"- You are a [helpful] assistant.",
			"+ You are a [concise] assistant.",
		]);
	});

	it("highlights Japanese by word", () => {
		expect(
			show(systemPromptDiff("今日は良い天気です。", "今日は悪い天気でした。")),
		).toEqual(["- 今日は[良い]天気[です]。", "+ 今日は[悪い]天気[でした]。"]);
	});

	it("keeps word highlights within each line", () => {
		expect(show(systemPromptDiff("one two\nthree", "one\nTWO three"))).toEqual([
			"- one[ two]",
			"- three",
			"+ one",
			"+ [TWO ]three",
		]);
	});

	it("shows added and removed lines without highlights", () => {
		expect(show(systemPromptDiff("a\nb\nc\n", "a\nc\nd\n"))).toEqual([
			"  a",
			"- b",
			"  c",
			"+ d",
		]);
	});

	it("adds no blank line for a difference in the final newline", () => {
		expect(show(systemPromptDiff("a\nb", "a\nb\nc\n"))).toEqual([
			"  a",
			"  b",
			"+ c",
		]);
		expect(show(systemPromptDiff("a\nb\n", "a\nx"))).toEqual([
			"  a",
			"- [b]",
			"+ [x]",
		]);
	});

	it("tells which side lacks the final newline", () => {
		const diff = systemPromptDiff("a\nb", "a\nb\n");
		expect(show(diff)).toEqual(["  a", "  b"]);
		expect(diff).toMatchObject({ missingNewlineAtEnd: "base" });
		expect(systemPromptDiff("a\n", "a")).toMatchObject({
			missingNewlineAtEnd: "target",
		});
		expect(systemPromptDiff("a\nb", "a\nc")).toMatchObject({
			missingNewlineAtEnd: undefined,
		});
		expect(systemPromptDiff("", "a")).toMatchObject({
			missingNewlineAtEnd: undefined,
		});
	});

	it(`collapses common lines more than ${DIFF_CONTEXT_LINES} lines away from changes`, () => {
		const lines = (from: number, to: number) =>
			Array.from({ length: to - from + 1 }, (_, i) => `l${from + i}`);
		const base = [
			...lines(1, 10),
			"old",
			...lines(11, 15),
			"gone",
			...lines(16, 25),
		];
		const target = [...lines(1, 10), "new", ...lines(11, 15), ...lines(16, 25)];
		expect(show(systemPromptDiff(base.join("\n"), target.join("\n")))).toEqual([
			"(7 lines: l1,l2,l3,l4,l5,l6,l7)",
			"  l8",
			"  l9",
			"  l10",
			"- [old]",
			"+ [new]",
			"  l11",
			"  l12",
			"  l13",
			"  l14",
			"  l15",
			"- gone",
			"  l16",
			"  l17",
			"  l18",
			"(7 lines: l19,l20,l21,l22,l23,l24,l25)",
		]);
	});

	it("keeps the last lines in view for a final newline difference", () => {
		expect(show(systemPromptDiff("1\n2\n3\n4\n5", "1\n2\n3\n4\n5\n"))).toEqual([
			"(2 lines: 1,2)",
			"  3",
			"  4",
			"  5",
		]);
	});
});
