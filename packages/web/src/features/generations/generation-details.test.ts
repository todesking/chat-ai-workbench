import { describe, expect, it } from "vitest";
import type { ToolRun } from "../../api/types.ts";
import { llmCall, toolRun } from "../../test-fixtures.ts";
import {
	conversationLink,
	displayedSettings,
	formatDuration,
	formatElapsed,
	formatShortTimestamp,
	formatTokens,
	prefetchFailures,
	presetLabel,
	RUNNING_REFETCH_MS,
	refetchIntervalFor,
	stepRows,
	stepTokens,
	toolOptionsRows,
	usageEntries,
} from "./generation-details.ts";

describe("formatDuration", () => {
	it("uses milliseconds, seconds or minutes by size", () => {
		expect(formatDuration(0)).toBe("0 ms");
		expect(formatDuration(850)).toBe("850 ms");
		expect(formatDuration(1234)).toBe("1.2 s");
		expect(formatDuration(59_940)).toBe("59.9 s");
		expect(formatDuration(65_000)).toBe("1 min 5 s");
		expect(formatDuration(-5)).toBe("0 ms");
	});
});

describe("formatElapsed", () => {
	it("is running until finished", () => {
		expect(formatElapsed(1000, null)).toBe("running");
		expect(formatElapsed(1000, undefined)).toBe("running");
		expect(formatElapsed(1000, 1500)).toBe("500 ms");
	});
});

describe("formatShortTimestamp", () => {
	const at = new Date(2026, 11, 31, 21, 5, 48).getTime();
	const day = 86_400_000;

	it("gives the time without seconds and year, also after New Year", () => {
		const text = formatShortTimestamp(at, at + 2 * day);
		expect(text).toMatch(/31/);
		expect(text).toMatch(/05/);
		expect(text).not.toMatch(/48|2026/);
	});

	it("gives the date with its year when it is long ago", () => {
		const text = formatShortTimestamp(at, at + 200 * day);
		expect(text).toMatch(/2026/);
		expect(text).toMatch(/31/);
		expect(text).not.toMatch(/05/);
	});
});

describe("usageEntries", () => {
	it("lists only the reported counts, in display order", () => {
		expect(
			usageEntries({ totalTokens: 30, inputTokens: 10, reasoningTokens: 0 }),
		).toEqual([
			{ key: "inputTokens", label: "Input tokens", value: 10 },
			{ key: "reasoningTokens", label: "Reasoning tokens", value: 0 },
			{ key: "totalTokens", label: "Total tokens", value: 30 },
		]);
	});

	it("lists cache writes after cache reads", () => {
		expect(
			usageEntries({
				totalTokens: 30,
				cacheWriteInputTokens: 4,
				cachedInputTokens: 6,
			}),
		).toEqual([
			{ key: "cachedInputTokens", label: "Cached input tokens", value: 6 },
			{
				key: "cacheWriteInputTokens",
				label: "Cache write input tokens",
				value: 4,
			},
			{ key: "totalTokens", label: "Total tokens", value: 30 },
		]);
	});

	it("is empty without usage", () => {
		expect(usageEntries(null)).toEqual([]);
		expect(usageEntries({})).toEqual([]);
	});
});

describe("conversationLink", () => {
	it("opens the reply's branch", () => {
		expect(conversationLink({ conversationId: "c1", messageId: "m1" })).toEqual(
			{ conversationId: "c1", search: { m: "m1" } },
		);
	});

	it("opens just the conversation without a message", () => {
		expect(conversationLink({ conversationId: "c1", messageId: null })).toEqual(
			{ conversationId: "c1", search: {} },
		);
	});
});

describe("presetLabel", () => {
	const presets = [{ id: "p1", name: "Preset One" }];

	it("shows the name, or the id when the preset is gone", () => {
		expect(presetLabel("p1", presets)).toBe("Preset One");
		expect(presetLabel("p2", presets)).toBe("p2");
		expect(presetLabel("p1", undefined)).toBe("p1");
		expect(presetLabel(null, presets)).toBeNull();
	});
});

describe("displayedSettings", () => {
	it("leaves out the system prompt, provider, model and preset", () => {
		expect(
			displayedSettings({
				provider: "p",
				model: "m",
				presetId: "p1",
				system: "Be brief",
				params: { temperature: 0.5 },
				extraBody: { x: 1 },
				tools: { web_fetch: {} },
				maxSteps: 3,
			}),
		).toEqual({
			params: { temperature: 0.5 },
			extraBody: { x: 1 },
			tools: { web_fetch: {} },
			maxSteps: 3,
		});
	});
});

describe("refetchIntervalFor", () => {
	it("polls only running generations", () => {
		expect(refetchIntervalFor({ status: "running" })).toBe(RUNNING_REFETCH_MS);
		expect(refetchIntervalFor({ status: "complete" })).toBe(false);
		expect(refetchIntervalFor(undefined)).toBe(false);
	});
});

describe("stepTokens", () => {
	it("shows input and output tokens", () => {
		expect(stepTokens({ inputTokens: 1200, outputTokens: 30 })).toBe(
			"1,200 / 30",
		);
		expect(stepTokens({ outputTokens: 30 })).toBe("- / 30");
		expect(stepTokens({})).toBe("- / -");
		expect(stepTokens(null)).toBe("-");
	});
});

describe("stepRows", () => {
	const call = llmCall({ startedAt: 1000, finishedAt: 1500 });
	const run = (overrides: Partial<ToolRun>) =>
		toolRun({ toolName: "web_fetch", ...overrides });
	const generation = {
		startedAt: 1000,
		finishedAt: null,
		llmCalls: [],
		toolRuns: [],
	};

	it("is null for generations with no more than one step", () => {
		expect(stepRows(generation)).toBeNull();
		expect(stepRows({ ...generation, llmCalls: [call] })).toBeNull();
		expect(
			stepRows({ ...generation, toolRuns: [run({ call: null })] }),
		).toBeNull();
	});

	it("describes each LLM call with the tool runs it asked for", () => {
		expect(
			stepRows({
				...generation,
				llmCalls: [
					{
						...call,
						usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
						finishReason: "tool-calls",
					},
					{
						...call,
						call: 1,
						startedAt: 2800,
						finishedAt: null,
						attempts: [
							{ startedAt: 2800, finishedAt: 2900, status: 503 },
							{ startedAt: 3000 },
						],
						finishReason: null,
						outputStart: 3,
						outputEnd: null,
					},
				],
				toolRuns: [
					run({
						toolCallId: "t1",
						startedAt: 1500,
						finishedAt: 2700,
						isError: false,
					}),
					run({
						toolCallId: "t2",
						startedAt: 1500,
						finishedAt: 1600,
						isError: true,
					}),
					run({ call: 1, toolCallId: "t3", startedAt: 3500 }),
				],
			}),
		).toEqual([
			{
				number: 1,
				kind: "llm",
				started: "+0 ms",
				// Until its last tool run ended.
				duration: "1.7 s",
				finishReason: "tool-calls",
				tokens: "10 / 5",
				attempts: 1,
				tools: [
					{ key: "0:t1", name: "web_fetch", isError: false, duration: "1.2 s" },
					{ key: "1:t2", name: "web_fetch", isError: true, duration: "100 ms" },
				],
			},
			{
				number: 2,
				kind: "llm",
				started: "+1.8 s",
				duration: "running",
				finishReason: "-",
				tokens: "-",
				attempts: 2,
				tools: [
					{
						key: "0:t3",
						name: "web_fetch",
						isError: false,
						duration: "running",
					},
				],
			},
		]);
	});

	it("puts the tool runs without an LLM call first as the prefetch", () => {
		const rows = stepRows({
			...generation,
			llmCalls: [{ ...call, startedAt: 1300 }],
			toolRuns: [
				run({
					call: null,
					toolCallId: "p1",
					startedAt: 1000,
					finishedAt: 1200,
					isError: false,
				}),
				run({
					call: null,
					toolCallId: "p2",
					callPart: 1,
					startedAt: 1000,
					finishedAt: 1250,
					isError: true,
				}),
			],
		});
		expect(rows).toEqual([
			{
				number: 1,
				kind: "prefetch",
				started: "+0 ms",
				duration: "250 ms",
				tools: [
					{
						key: "0:p1",
						name: "web_fetch",
						isError: false,
						duration: "200 ms",
					},
					{ key: "1:p2", name: "web_fetch", isError: true, duration: "250 ms" },
				],
			},
			expect.objectContaining({
				number: 2,
				kind: "llm",
				started: "+300 ms",
				tools: [],
			}),
		]);
	});

	it("ends a step with a tool run that never ended when the generation did", () => {
		const rows = stepRows({
			...generation,
			finishedAt: 2000,
			llmCalls: [{ ...call, startedAt: 1300 }],
			toolRuns: [run({ call: null, startedAt: 1000 })],
		});
		expect(rows?.map((row) => row.duration)).toEqual(["1.0 s", "200 ms"]);
	});
});

describe("prefetchFailures", () => {
	it("reads the failures of a prefetch_failed error", () => {
		const failures = [
			{ url: "https://a.test/", code: "http_error", message: "m" },
		];
		expect(
			prefetchFailures({ code: "prefetch_failed", details: { failures } }),
		).toEqual(failures);
	});

	it("is null for other errors and missing details", () => {
		expect(prefetchFailures(null)).toBeNull();
		expect(prefetchFailures({ code: "prefetch_failed" })).toBeNull();
		expect(
			prefetchFailures({ code: "other", details: { failures: [] } }),
		).toBeNull();
	});
});

describe("toolOptionsRows", () => {
	it("lists each tool's options with their values as JSON", () => {
		expect(
			toolOptionsRows({
				web_fetch: { maxChars: 500, mode: "fast", safe: false },
				search: {},
			}),
		).toEqual([
			{
				name: "web_fetch",
				options: [
					{ key: "maxChars", value: "500" },
					{ key: "mode", value: '"fast"' },
					{ key: "safe", value: "false" },
				],
			},
			{ name: "search", options: [] },
		]);
	});

	it("gives nothing when the options were not recorded", () => {
		expect(toolOptionsRows(null)).toBeNull();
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
