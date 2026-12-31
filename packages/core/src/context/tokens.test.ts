import type { ContentPart, ModelContext } from "@caw/shared";
import { describe, expect, it } from "vitest";
import type { ContextPartReader } from "./render.ts";
import { loadTokenCounter } from "./token-counter.ts";
import {
	allocateInputTokens,
	allocateOutputTokens,
	apportion,
	type InputSizes,
	inputSizes,
	type OutputSizes,
	outputSizes,
	type SizeSource,
} from "./tokens.ts";

// One token per character, so that sizes are easy to tell.
const count = (text: string) => text.length;

const BODY = "b".repeat(64);
const ATTACHMENT = "c".repeat(64);
const IMAGE = "d".repeat(64);

function source(blobs: Record<string, string> = {}): SizeSource {
	return { count, blobText: (hash) => blobs[hash] };
}

function reader(
	messages: Record<string, ContentPart[]>,
	output: ContentPart[] = [],
): ContextPartReader {
	return {
		messagePart: (id, index) => messages[id]?.[index],
		outputPart: (index) => output[index],
	};
}

function estimates(tokens: readonly number[], cached: readonly number[] = []) {
	return tokens.map((value, index) => ({
		tokens: value,
		cachedTokens: cached[index] ?? 0,
	}));
}

describe("apportion", () => {
	it("splits a total in proportion, adding up to it exactly", () => {
		expect(apportion(101, [10, 30, 20, 40])).toEqual([10, 30, 20, 41]);
		expect(apportion(10, [1, 1, 1])).toEqual([4, 3, 3]);
		for (const total of [0, 1, 7, 999, 12345]) {
			const shares = apportion(total, [3, 0, 17, 5, 1, 9]);
			expect(shares?.reduce((a, b) => a + b, 0)).toBe(total);
		}
		expect(apportion(5, [0, 0])).toBeUndefined();
		expect(apportion(5, [])).toBeUndefined();
	});
});

describe("allocateInputTokens", () => {
	const sizes: InputSizes = {
		system: [10],
		tools: [30],
		messages: [[20, null], [40]],
		uncounted: false,
	};

	it("scales the sizes to the reported input tokens", () => {
		const result = allocateInputTokens(sizes, { inputTokens: 101 });
		expect(result).toEqual({
			scaled: true,
			unattributed: 0,
			tools: estimates([30]),
			system: estimates([10]),
			messages: [
				{ parts: [{ tokens: 20, cachedTokens: 0 }, null] },
				{ parts: [{ tokens: 41, cachedTokens: 0 }] },
			],
		});
		const all = [
			...result.tools,
			...result.system,
			...result.messages.flatMap((message) => message.parts),
		];
		expect(all.reduce((total, part) => total + (part?.tokens ?? 0), 0)).toBe(
			101,
		);
	});

	it("keeps the counts with a part it cannot count, leaving the rest unattributed", () => {
		const uncounted = { ...sizes, uncounted: true };
		expect(allocateInputTokens(uncounted, { inputTokens: 1100 })).toEqual({
			scaled: false,
			unattributed: 1000,
			tools: estimates([30]),
			system: estimates([10]),
			messages: [
				{ parts: [{ tokens: 20, cachedTokens: 0 }, null] },
				{ parts: [{ tokens: 40, cachedTokens: 0 }] },
			],
		});
		expect(
			allocateInputTokens(uncounted, { inputTokens: 50 }).unattributed,
		).toBe(0);
	});

	it("gives the counts as they are without a reported count", () => {
		for (const usage of [undefined, { outputTokens: 5 }]) {
			expect(allocateInputTokens(sizes, usage)).toEqual({
				scaled: false,
				unattributed: null,
				tools: estimates([30]),
				system: estimates([10]),
				messages: [
					{ parts: [{ tokens: 20, cachedTokens: 0 }, null] },
					{ parts: [{ tokens: 40, cachedTokens: 0 }] },
				],
			});
		}
	});

	it("leaves the input unattributed when nothing has a size", () => {
		expect(
			allocateInputTokens(
				{ system: [0], tools: [], messages: [[null]], uncounted: false },
				{ inputTokens: 12 },
			),
		).toEqual({
			scaled: true,
			unattributed: 12,
			tools: [],
			system: estimates([0]),
			messages: [{ parts: [null] }],
		});
	});

	it("fills the cached tokens from the tools, the system, then the parts", () => {
		const result = allocateInputTokens(sizes, {
			inputTokens: 100,
			cachedInputTokens: 45,
		});
		expect(result.tools).toEqual(estimates([30], [30]));
		expect(result.system).toEqual(estimates([10], [10]));
		expect(result.messages).toEqual([
			{ parts: [{ tokens: 20, cachedTokens: 5 }, null] },
			{ parts: [{ tokens: 40, cachedTokens: 0 }] },
		]);
		// Without scaling, from the counts.
		const unscaled = allocateInputTokens(sizes, { cachedInputTokens: 35 });
		expect(unscaled.tools).toEqual(estimates([30], [30]));
		expect(unscaled.system).toEqual(estimates([10], [5]));
	});
});

describe("allocateOutputTokens", () => {
	const sizes: OutputSizes = {
		parts: [
			{ tokens: 30, reasoning: true },
			{ tokens: 10, reasoning: false },
			{ tokens: 10, reasoning: false },
			null,
		],
		uncounted: false,
	};

	it("gives the reasoning tokens to the reasoning parts and the rest to the others", () => {
		expect(
			allocateOutputTokens(sizes, { outputTokens: 100, reasoningTokens: 60 }),
		).toEqual({ scaled: true, unattributed: 0, parts: [60, 20, 20, null] });
		// Reasoning tokens are part of the output tokens.
		expect(
			allocateOutputTokens(sizes, { outputTokens: 50, reasoningTokens: 80 }),
		).toEqual({ scaled: true, unattributed: 0, parts: [50, 0, 0, null] });
	});

	it("leaves the reasoning tokens unattributed without reasoning parts", () => {
		const hidden: OutputSizes = {
			parts: [{ tokens: 10, reasoning: false }, null],
			uncounted: false,
		};
		expect(
			allocateOutputTokens(hidden, { outputTokens: 100, reasoningTokens: 60 }),
		).toEqual({ scaled: true, unattributed: 60, parts: [40, null] });
	});

	it("gives the reasoning tokens to the only reasoning part without text", () => {
		const hidden: OutputSizes = {
			parts: [
				{ tokens: 0, reasoning: true },
				{ tokens: 10, reasoning: false },
			],
			uncounted: false,
		};
		expect(
			allocateOutputTokens(hidden, {
				outputTokens: 6054,
				reasoningTokens: 123,
			}),
		).toEqual({ scaled: true, unattributed: 0, parts: [123, 5931] });
		// Not known to be 0 when none are reported.
		for (const usage of [
			{ outputTokens: 50 },
			{ outputTokens: 50, reasoningTokens: 0 },
		]) {
			expect(allocateOutputTokens(hidden, usage)).toEqual({
				scaled: true,
				unattributed: 0,
				parts: [null, 50],
			});
		}
		expect(allocateOutputTokens(hidden, undefined)).toEqual({
			scaled: false,
			unattributed: null,
			parts: [null, 10],
		});
	});

	it("does not count reasoning parts without text among several", () => {
		const text = { tokens: 10, reasoning: false };
		const empty = { tokens: 0, reasoning: true };
		const usage = { outputTokens: 100, reasoningTokens: 60 };
		expect(
			allocateOutputTokens(
				{ parts: [empty, text, empty], uncounted: false },
				usage,
			),
		).toEqual({ scaled: true, unattributed: 60, parts: [null, 40, null] });
		expect(
			allocateOutputTokens(
				{
					parts: [{ tokens: 5, reasoning: true }, empty, text],
					uncounted: false,
				},
				usage,
			),
		).toEqual({ scaled: true, unattributed: 0, parts: [60, null, 40] });
	});

	it("splits the output over every part without reasoning tokens", () => {
		expect(allocateOutputTokens(sizes, { outputTokens: 25 })).toEqual({
			scaled: true,
			unattributed: 0,
			parts: [15, 5, 5, null],
		});
	});

	it("gives the counts as they are without a reported count", () => {
		expect(allocateOutputTokens(sizes, { inputTokens: 5 })).toEqual({
			scaled: false,
			unattributed: null,
			parts: [30, 10, 10, null],
		});
		expect(
			allocateOutputTokens({ ...sizes, uncounted: true }, { outputTokens: 80 }),
		).toEqual({ scaled: false, unattributed: 30, parts: [30, 10, 10, null] });
	});
});

describe("inputSizes", () => {
	const call = {
		type: "tool-call",
		toolCallId: "call_1",
		toolName: "fetch",
		input: { u: 1 },
	} as const;
	const result = {
		type: "tool-result",
		toolCallId: "call_1",
		toolName: "fetch",
		isError: false,
		output: { ok: true },
		body: { blobHash: BODY, mediaType: "text/markdown" },
	} as const;

	it("counts the parts as they are sent", () => {
		const context: ModelContext = {
			system: [{ source: "settings", text: "Be brief" }],
			tools: [{ name: "fetch", description: "Fetch", inputSchema: {} }],
			toolChoice: "auto",
			messages: [
				{
					role: "user",
					parts: [
						{ ref: { message: "u", part: 0 } },
						{ ref: { message: "u", part: 1 } },
						{ ref: { message: "u", part: 2 } },
						{ ref: { message: "u", part: 3 }, treatment: { type: "omitted" } },
						{ ref: { message: "gone", part: 0 } },
						{ ref: { message: "u", part: 4 } },
					],
				},
				{
					role: "assistant",
					parts: [
						{ ref: { message: "a", part: 0 } },
						{ ref: { message: "a", part: 1 } },
						{ ref: { message: "a", part: 2 } },
						{ ref: { message: "a", part: 3 } },
						{ ref: { message: "a", part: 4 } },
						{ ref: { message: "a", part: 5 } },
						{ ref: { message: "a", part: 6 } },
					],
				},
				{
					role: "assistant",
					parts: [
						{ ref: { output: 0 } },
						{
							ref: { output: 1 },
							treatment: { type: "elided", placeholder: "[cut]" },
						},
						{
							ref: { output: 2 },
							treatment: { type: "elided", placeholder: "[gone]" },
						},
					],
				},
			],
		};
		const sizes = inputSizes(
			context,
			reader(
				{
					u: [
						{ type: "text", text: "hello" },
						{
							type: "file",
							blobHash: ATTACHMENT,
							mediaType: "text/plain; charset=utf-8",
							filename: "a.txt",
						},
						// Not sent in user messages.
						{ type: "reasoning", text: "x" },
						{ type: "text", text: "omitted" },
						result,
					],
					a: [
						{ type: "reasoning", text: "think" },
						call,
						// The sources are not sent.
						{ ...result, sources: [{ sourceId: "turn0url0", title: "A" }] },
						// A second result for the same call is not sent.
						result,
						// No result follows it: not sent.
						{ ...call, toolCallId: "call_2" },
						{
							type: "source",
							sourceId: "s1",
							url: "https://example.com",
						},
						{ type: "text", text: "done" },
					],
				},
				[
					{ ...call, toolCallId: "call_3" },
					{ ...result, toolCallId: "call_3" },
					{ type: "text", text: "a long text" },
				],
			),
			source({ [BODY]: "body", [ATTACHMENT]: "notes" }),
		);
		const attachment =
			'<attachment filename="a.txt" media-type="text/plain">\nnotes\n</attachment>';
		expect(sizes).toEqual({
			system: [8],
			tools: ["fetch".length + "Fetch".length + "{}".length],
			messages: [
				[5, attachment.length, null, null, null, null],
				[
					5,
					"fetch".length + '{"u":1}'.length,
					'{"ok":true}'.length + "body".length,
					null,
					null,
					null,
					4,
				],
				[
					"fetch".length + '{"u":1}'.length,
					// The placeholder is sent as the output, without the body.
					'"[cut]"'.length,
					"[gone]".length,
				],
			],
			uncounted: false,
		});
	});

	it("does not count reasoning without its text", () => {
		const context: ModelContext = {
			system: [],
			tools: [],
			messages: [
				{
					role: "assistant",
					parts: [
						{ ref: { inline: { type: "reasoning", text: "" } } },
						{ ref: { inline: { type: "text", text: "Hi" } } },
					],
				},
			],
		};
		const sizes = inputSizes(
			context,
			{ messagePart: () => undefined, outputPart: () => undefined },
			{ count: (text) => text.length, blobText: () => undefined },
		);
		expect(sizes.messages).toEqual([[null, 2]]);
		expect(sizes.uncounted).toBe(false);
	});

	it("does not count a hosted tool, leaving the input unscaled", () => {
		const context: ModelContext = {
			system: [{ source: "settings", text: "Be brief" }],
			tools: [
				{ name: "fetch", description: "Fetch", inputSchema: {} },
				{
					name: "web_search",
					description: "Search",
					inputSchema: {},
					hosted: { options: {} },
				},
			],
			toolChoice: "auto",
			messages: [],
		};
		const sizes = inputSizes(context, reader({}), source());
		expect(sizes).toEqual({
			system: [8],
			tools: [12, 0],
			messages: [],
			uncounted: true,
		});
		expect(allocateInputTokens(sizes, { inputTokens: 9000 })).toMatchObject({
			scaled: false,
			unattributed: 8980,
			tools: estimates([12, 0]),
		});
	});

	it("does not count a compaction, nor what it stands for", () => {
		const sizes = inputSizes(
			{
				system: [],
				tools: [],
				messages: [
					{
						role: "assistant",
						parts: [
							{
								ref: { message: "a", part: 0 },
								treatment: { type: "compacted" },
							},
							{ ref: { message: "a", part: 1 } },
							{ ref: { message: "a", part: 2 } },
						],
					},
				],
			},
			reader({
				a: [
					{ type: "text", text: "earlier" },
					{ type: "compaction", providerMetadata: {} },
					{ type: "text", text: "later" },
				],
			}),
			source(),
		);
		expect(sizes.messages).toEqual([[null, null, 5]]);
		expect(sizes.uncounted).toBe(true);
		expect(allocateInputTokens(sizes, { inputTokens: 100 })).toMatchObject({
			scaled: false,
			unattributed: 95,
		});
	});

	it("marks files that are not text as uncounted", () => {
		const sizes = inputSizes(
			{
				system: [],
				tools: [],
				messages: [
					{
						role: "user",
						parts: [
							{ ref: { message: "u", part: 0 } },
							{ ref: { message: "u", part: 1 } },
						],
					},
				],
			},
			reader({
				u: [
					{ type: "file", blobHash: IMAGE, mediaType: "image/png" },
					{ type: "text", text: "what is it" },
				],
			}),
			source(),
		);
		expect(sizes.messages).toEqual([[null, 10]]);
		expect(sizes.uncounted).toBe(true);
	});
});

describe("outputSizes", () => {
	it("counts what the model wrote and nothing else", () => {
		expect(
			outputSizes(
				[
					{ type: "reasoning", text: "think" },
					{ type: "text", text: "hi" },
					{
						type: "tool-call",
						toolCallId: "c",
						toolName: "f",
						input: { a: 1 },
					},
					{
						type: "tool-result",
						toolCallId: "c",
						toolName: "f",
						isError: false,
						output: { ok: true },
					},
					{ type: "source", sourceId: "s", url: "https://example.com" },
					undefined,
				],
				count,
			),
		).toEqual({
			parts: [
				{ tokens: 5, reasoning: true },
				{ tokens: 2, reasoning: false },
				{ tokens: 1 + '{"a":1}'.length, reasoning: false },
				null,
				null,
				null,
			],
			uncounted: false,
		});
		expect(
			outputSizes(
				[{ type: "file", blobHash: IMAGE, mediaType: "image/png" }],
				count,
			),
		).toEqual({ parts: [null], uncounted: true });
		expect(
			outputSizes([{ type: "compaction", providerMetadata: {} }], count),
		).toEqual({ parts: [null], uncounted: true });
	});
});

describe("loadTokenCounter", () => {
	it("counts special token strings as ordinary text", async () => {
		const countTokens = await loadTokenCounter();
		expect(countTokens("")).toBe(0);
		const plain = countTokens("a <|endoftext|> b <|im_start|>");
		// More than the one token each would be as a special token.
		expect(plain).toBeGreaterThan(6);
		expect(countTokens("hello world")).toBe(2);
	});
});
