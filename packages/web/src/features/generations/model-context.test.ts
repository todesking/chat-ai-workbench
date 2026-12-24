import { describe, expect, it } from "vitest";
import type { ModelContext, ModelContextPart } from "../../api/types.ts";
import {
	contextSegments,
	missingPartCount,
	partTypesLabel,
	sentResults,
} from "./model-context.ts";

const text = (value: string) => ({ type: "text" as const, text: value });
const reasoning = { type: "reasoning" as const, text: "think" };
const result = {
	type: "tool-result" as const,
	toolCallId: "t1",
	toolName: "web_fetch",
	isError: false,
	output: { title: "A" },
	body: { blobHash: "a".repeat(64), mediaType: "text/plain" },
};

const sent = (index: number, part: ModelContextPart["part"]) => ({
	ref: { message: "m1", part: index },
	part,
});

describe("contextSegments", () => {
	it("groups consecutive parts shown the same way", () => {
		const parts: ModelContextPart[] = [
			sent(0, text("a")),
			sent(1, text("b")),
			{ ...sent(2, reasoning), treatment: { type: "omitted" } },
			{ ...sent(3, result), treatment: { type: "omitted" } },
			sent(4, null),
			{ ...sent(5, null), treatment: { type: "omitted" } },
			{ ref: { inline: text("c") }, part: text("c") },
			{
				...sent(6, result),
				treatment: { type: "elided", placeholder: "(gone)" },
			},
			{
				...sent(7, text("long")),
				treatment: { type: "elided", placeholder: "(short)" },
			},
		];
		expect(contextSegments(parts)).toEqual([
			{ kind: "sent", parts: [text("a"), text("b")], index: 0 },
			{ kind: "omitted", parts: [reasoning, result], index: 2 },
			{ kind: "missing", count: 2, index: 4 },
			{ kind: "inline", parts: [text("c")], index: 6 },
			{ kind: "elided", part: result, placeholder: "(gone)", index: 7 },
			{ kind: "elided", part: text("long"), placeholder: "(short)", index: 8 },
		]);
	});

	it("keeps what a compaction stands for apart from what is not sent otherwise", () => {
		const compaction = {
			type: "compaction" as const,
			providerMetadata: { openai: { itemId: "cmp_1" } },
		};
		const parts: ModelContextPart[] = [
			{ ...sent(0, reasoning), treatment: { type: "omitted" } },
			{ ...sent(1, text("a")), treatment: { type: "compacted" } },
			{ ...sent(2, result), treatment: { type: "compacted" } },
			sent(3, compaction),
			sent(4, text("b")),
			{ ...sent(5, compaction), treatment: { type: "omitted" } },
		];
		expect(contextSegments(parts)).toEqual([
			{ kind: "omitted", parts: [reasoning], index: 0 },
			{ kind: "compacted", parts: [text("a"), result], index: 1 },
			{ kind: "sent", parts: [compaction, text("b")], index: 3 },
			{ kind: "omitted", parts: [compaction], index: 5 },
		]);
	});
});

describe("sentResults", () => {
	it("gives an elided tool result the placeholder as its output", () => {
		expect(
			sentResults([
				sent(0, text("a")),
				sent(1, null),
				{
					...sent(2, result),
					treatment: { type: "elided", placeholder: "(gone)" },
				},
			]),
		).toEqual([
			text("a"),
			{
				type: "tool-result",
				toolCallId: "t1",
				toolName: "web_fetch",
				isError: false,
				output: "(gone)",
			},
		]);
	});
});

describe("missingPartCount", () => {
	it("counts the parts not found in every message", () => {
		const context: ModelContext = {
			system: [],
			tools: [],
			messages: [
				{ role: "user", messageId: "m1", parts: [sent(0, null)] },
				{
					role: "assistant",
					messageId: "m2",
					parts: [sent(0, text("a")), sent(1, null), sent(2, null)],
				},
			],
		};
		expect(missingPartCount(context)).toBe(3);
	});
});

describe("partTypesLabel", () => {
	it("lists the kinds of parts once each", () => {
		expect(partTypesLabel([reasoning, result, reasoning, text("a")])).toBe(
			"reasoning, tool result, text",
		);
	});
});
