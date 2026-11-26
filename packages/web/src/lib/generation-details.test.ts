import { describe, expect, it } from "vitest";
import {
	conversationLink,
	displayedSettings,
	formatDuration,
	formatElapsed,
	presetLabel,
	prettyJson,
	RUNNING_REFETCH_MS,
	refetchIntervalFor,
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
