import type {
	ContentPart,
	ContextMessage,
	ContextPart,
	MessageRole,
	ModelContext,
	ToolCallPart,
	ToolResultPart,
} from "@caw/shared";
import { describe, expect, it, vi } from "vitest";
import {
	ELIDED_TOOL_RESULT,
	elidedPartKeys,
	elideToolResults,
} from "./elide.ts";
import type { ContextPartReader } from "./render.ts";
import type { SizeSource } from "./tokens.ts";

// One token per character, so that sizes are easy to tell.
const count = (text: string) => text.length;
const PLACEHOLDER_SIZE = count(JSON.stringify(ELIDED_TOOL_RESULT));

type TestMessage = {
	role: MessageRole;
	content: ContentPart[];
	treatments?: Record<number, ContextPart["treatment"]>;
};

type Conversation = {
	messages: TestMessage[];
	output?: ContentPart[];
};

function call(toolCallId: string, extra: Partial<ToolCallPart> = {}) {
	return {
		type: "tool-call" as const,
		toolCallId,
		toolName: "t",
		input: {},
		...extra,
	};
}

// A result of `size` tokens.
function result(
	toolCallId: string,
	size: number,
	extra: Partial<ToolResultPart> = {},
) {
	return {
		type: "tool-result" as const,
		toolCallId,
		toolName: "t",
		isError: false,
		output: "x".repeat(size - 2),
		...extra,
	};
}

// A call, of 3 tokens, and its result.
function used(toolCallId: string, size: number): ContentPart[] {
	return [call(toolCallId), result(toolCallId, size)];
}

function text(value: string): ContentPart {
	return { type: "text", text: value };
}

function user(value: string): TestMessage {
	return { role: "user", content: [text(value)] };
}

function reply(...content: ContentPart[]): TestMessage {
	return { role: "assistant", content };
}

function contextOf({ messages, output }: Conversation): ModelContext {
	const given = messages.map(
		({ role, content, treatments }, m): ContextMessage => ({
			role,
			parts: content.map((_, part) => {
				const treatment = treatments?.[part];
				const ref = { message: `m${m}`, part };
				return treatment === undefined ? { ref } : { ref, treatment };
			}),
		}),
	);
	if (output !== undefined) {
		given.push({
			role: "assistant",
			parts: output.map((_, index) => ({ ref: { output: index } })),
		});
	}
	return { system: [], tools: [], messages: given };
}

function readerOf({ messages, output }: Conversation): ContextPartReader {
	return {
		messagePart: (id, index) => messages[Number(id.slice(1))]?.content[index],
		outputPart: (index) => output?.[index],
	};
}

function elide(
	conversation: Conversation,
	threshold: number,
	{
		elidedBefore = [],
		source = { count, blobText: () => undefined },
	}: { elidedBefore?: Iterable<string>; source?: SizeSource } = {},
): ModelContext {
	return elideToolResults(contextOf(conversation), {
		threshold,
		elidedBefore: new Set(elidedBefore),
		reader: readerOf(conversation),
		source,
	});
}

function elidedKeys(...args: Parameters<typeof elide>): string[] {
	return [...elidedPartKeys(elide(...args))];
}

// What eliding a result of 1000 tokens saves.
const SAVED = 1000 - PLACEHOLDER_SIZE;

describe("elideToolResults", () => {
	// 6 results of 1000 tokens, all read, with 20 tokens of calls and text.
	const sixResults: Conversation = {
		messages: [
			reply(...used("a", 1000), ...used("b", 1000), text("A")),
			user("B"),
		],
		output: [...["c", "d", "e", "f"].flatMap((id) => used(id, 1000)), text("")],
	};

	it("changes nothing up to the threshold", () => {
		expect(elide(sixResults, 6020)).toEqual(contextOf(sixResults));
		expect(elidedKeys(sixResults, 6019)).not.toEqual([]);
	});

	it("elides the oldest results until half of the threshold is left", () => {
		const threshold = 2 * (6020 - 4 * SAVED);
		const elided = elide(sixResults, threshold);
		expect([...elidedPartKeys(elided)]).toEqual([
			"m0 1",
			"m0 3",
			"output 1",
			"output 3",
		]);
		expect(elided.messages[0]?.parts.slice(0, 2)).toEqual([
			{ ref: { message: "m0", part: 0 } },
			{
				ref: { message: "m0", part: 1 },
				treatment: { type: "elided", placeholder: ELIDED_TOOL_RESULT },
			},
		]);
		expect(elidedKeys(sixResults, threshold - 1)).toHaveLength(5);
	});

	it("elides all it can when that does not reach the threshold", () => {
		const conversation: Conversation = {
			messages: [user("x".repeat(5000)), ...sixResults.messages],
			output: sixResults.output ?? [],
		};
		expect(elidedKeys(conversation, 3000)).toHaveLength(6);
	});

	it("keeps the results the model has not read yet", () => {
		const unread = [
			...["c", "d", "e"].map((id) => call(id)),
			...["c", "d", "e"].map((id) => result(id, 1000)),
		];
		const conversation: Conversation = { ...sixResults, output: unread };
		expect(elidedKeys(conversation, 100)).toEqual(["m0 1", "m0 3"]);
		// Not read by what the user or the application adds.
		const interrupted: Conversation = {
			messages: [...sixResults.messages, reply(...unread), user("Go on")],
		};
		expect(elidedKeys(interrupted, 100)).toEqual(["m0 1", "m0 3"]);
		const prefetched = [call("p", { origin: "app" }), result("p", 1000)];
		expect(elidedKeys({ ...interrupted, output: prefetched }, 100)).toEqual([
			"m0 1",
			"m0 3",
		]);
		for (const written of [
			text("a"),
			{ type: "reasoning" as const, text: "" },
			call("q"),
		]) {
			expect(
				elidedKeys({ ...interrupted, output: [...prefetched, written] }, 100),
			).toHaveLength(6);
		}
	});

	it("keeps short results, those of the provider and those with a treatment", () => {
		const hosted = { providerExecuted: true as const };
		const conversation: Conversation = {
			messages: [
				{
					...reply(...used("a", 1000), ...used("b", 1000)),
					treatments: {
						0: { type: "compacted" },
						1: { type: "compacted" },
						2: { type: "omitted" },
						3: { type: "omitted" },
					},
				},
				reply(
					call("c", hosted),
					result("c", 1000, hosted),
					...used("d", PLACEHOLDER_SIZE),
					...used("e", PLACEHOLDER_SIZE + 1),
					// Without its call, not sent.
					result("f", 1000),
					...used("g", 1000),
					text("A"),
				),
			],
		};
		const elided = elide(conversation, 100);
		expect([...elidedPartKeys(elided)]).toEqual(["m1 5", "m1 8"]);
		expect(elided.messages[0]).toEqual(contextOf(conversation).messages[0]);
	});

	it("elides nothing more to save less than a tenth of the threshold", () => {
		const withResult = (size: number): Conversation => ({
			messages: [
				user("x".repeat(10_000)),
				reply(...used("a", size), text("A")),
			],
		});
		const least = PLACEHOLDER_SIZE + 1000;
		expect(elidedKeys(withResult(least - 1), 10_000)).toEqual([]);
		expect(elidedKeys(withResult(least), 10_000)).toEqual(["m1 1"]);
		// Those elided before stay so.
		expect(
			elidedKeys(
				{ messages: [...withResult(1000).messages, reply(...used("b", 500))] },
				10_000,
				{ elidedBefore: ["m1 1"] },
			),
		).toEqual(["m1 1"]);
	});

	it("keeps eliding what was elided before, but for what is not sent", () => {
		const elidedBefore = ["m0 1", "output 3"];
		expect(elidedKeys(sixResults, 100_000, { elidedBefore })).toEqual(
			elidedBefore,
		);
		// Its smaller size counts.
		expect(elidedKeys(sixResults, 6020 - 2 * SAVED, { elidedBefore })).toEqual(
			elidedBefore,
		);
		const compacted: Conversation = {
			messages: sixResults.messages.map((message) => ({
				...message,
				treatments: { 0: { type: "compacted" }, 1: { type: "compacted" } },
			})),
		};
		expect(elidedKeys(compacted, 100_000, { elidedBefore })).toEqual([]);
	});

	it("elides the same results until the threshold is exceeded again", () => {
		const threshold = 4000;
		const output: ContentPart[] = [];
		const counts: number[] = [];
		let elidedBefore: string[] = [];
		for (let i = 0; i < 12; i++) {
			output.push(...used(`c${i}`, 1000));
			const elided = elidedKeys({ messages: [user("Go")], output }, threshold, {
				elidedBefore,
			});
			expect(elided.slice(0, elidedBefore.length)).toEqual(elidedBefore);
			counts.push(elided.length);
			elidedBefore = elided;
		}
		expect(counts).toEqual([0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 9, 9]);
	});

	it("counts the parts it has counted before only once", () => {
		const counted = vi.fn(count);
		const source: SizeSource = {
			count: counted,
			blobText: vi.fn(() => "body"),
			known: new Map(),
		};
		const first: ContentPart[] = [
			call("a"),
			result("a", 1000, {
				output: "first",
				body: { blobHash: "b", mediaType: "text/plain" },
			}),
			text("one"),
		];
		elide({ messages: [], output: first }, 5000, { source });
		counted.mockClear();
		elide({ messages: [], output: [...first, text("two")] }, 5000, { source });
		expect(counted.mock.calls).toEqual([["two"]]);
		expect(source.blobText).toHaveBeenCalledTimes(1);
	});
});

describe("elidedPartKeys", () => {
	it("refers to the output as the parts of the message it became", () => {
		const context = elide(
			{
				messages: [reply(...used("a", 1000))],
				output: [...used("b", 1000), text("")],
			},
			100,
		);
		expect([...elidedPartKeys(context)]).toEqual(["m0 1", "output 1"]);
		expect([...elidedPartKeys(context, "m1")]).toEqual(["m0 1", "m1 1"]);
	});
});
