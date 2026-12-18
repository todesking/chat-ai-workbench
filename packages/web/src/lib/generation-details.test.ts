import { describe, expect, it } from "vitest";
import type { GenerationStep } from "./api-types.ts";
import {
	conversationLink,
	displayedSettings,
	formatDuration,
	formatElapsed,
	llmStepIndexes,
	prefetchFailures,
	presetLabel,
	prettyJson,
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

describe("prettyJson", () => {
	it("indents values and JSON text and keeps other text", () => {
		expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
		expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
		expect(prettyJson("not json")).toBe("not json");
	});
});

describe("stepTokens", () => {
	it("shows input and output tokens", () => {
		expect(stepTokens({ inputTokens: 1200, outputTokens: 30 })).toBe(
			"1,200 / 30",
		);
		expect(stepTokens({ outputTokens: 30 })).toBe("- / 30");
		expect(stepTokens({})).toBe("- / -");
		expect(stepTokens(undefined)).toBe("-");
	});
});

describe("stepRows", () => {
	const step: GenerationStep = {
		kind: "llm",
		startedAt: 1000,
		finishedAt: 1500,
		attempts: [{ startedAt: 1000, finishedAt: 1500, status: 200 }],
		toolRuns: [],
	};

	it("is null for generations with no more than one step", () => {
		expect(stepRows([], 1000)).toBeNull();
		expect(stepRows([step], 1000)).toBeNull();
	});

	it("describes each step with its tool runs", () => {
		expect(
			stepRows(
				[
					{
						...step,
						usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
						finishReason: "tool-calls",
						toolRuns: [
							{
								toolCallId: "t1",
								toolName: "web_fetch",
								startedAt: 1500,
								finishedAt: 2700,
							},
							{
								toolCallId: "t2",
								toolName: "web_fetch",
								startedAt: 1500,
								finishedAt: 1600,
								isError: true,
							},
						],
					},
					{
						kind: "llm",
						startedAt: 2800,
						attempts: [
							{ startedAt: 2800, finishedAt: 2900, status: 503 },
							{ startedAt: 3000 },
						],
						toolRuns: [
							{ toolCallId: "t3", toolName: "web_fetch", startedAt: 3500 },
						],
					},
				],
				1000,
			),
		).toEqual([
			{
				number: 1,
				kind: "llm",
				started: "+0 ms",
				duration: "500 ms",
				finishReason: "tool-calls",
				tokens: "10 / 5",
				attempts: 1,
				tools: [
					{ key: "t1", name: "web_fetch", isError: false, duration: "1.2 s" },
					{ key: "t2", name: "web_fetch", isError: true, duration: "100 ms" },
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
					{ key: "t3", name: "web_fetch", isError: false, duration: "running" },
				],
			},
		]);
	});
});

describe("prefetch steps", () => {
	const prefetch: GenerationStep = {
		kind: "prefetch",
		startedAt: 1000,
		finishedAt: 1200,
		attempts: [],
		toolRuns: [
			{
				toolCallId: "p1",
				toolName: "web_fetch",
				startedAt: 1000,
				finishedAt: 1200,
			},
		],
	};
	const llm: GenerationStep = {
		kind: "llm",
		startedAt: 1300,
		finishedAt: 1500,
		attempts: [{ startedAt: 1300, finishedAt: 1500, status: 200 }],
		toolRuns: [],
	};

	it("tabulates a prefetch step with the one LLM call", () => {
		const rows = stepRows([prefetch, llm], 1000);
		expect(rows?.map((row) => row.kind)).toEqual(["prefetch", "llm"]);
		expect(rows?.[0]?.tools).toEqual([
			{ key: "p1", name: "web_fetch", isError: false, duration: "200 ms" },
		]);
	});

	it("lists the indexes of the LLM steps", () => {
		expect(llmStepIndexes([prefetch, llm, llm])).toEqual([1, 2]);
		expect(llmStepIndexes([prefetch])).toEqual([]);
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
