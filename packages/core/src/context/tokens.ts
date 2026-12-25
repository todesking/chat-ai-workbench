import type {
	ContentPart,
	ContextMessage,
	GenerationUsage,
	LlmCallInputTokens,
	LlmCallOutputTokens,
	LlmCallTokens,
	MessageRole,
	ModelContext,
	TokenEstimate,
} from "@caw/shared";
import { getBlob } from "../db/blobs.ts";
import type { Db } from "../db/database.ts";
import { getLlmCall } from "../db/generation-records.ts";
import { getGeneration } from "../db/generations.ts";
import {
	isTextAttachment,
	sentParts,
	sentToolCallInput,
	textAttachment,
	toolResultTexts,
} from "../llm/messages.ts";
import {
	type ContextPartReader,
	contextPartKey,
	renderContextPart,
} from "./render.ts";
import { storedContextReader } from "./resolve.ts";
import { type CountTokens, loadTokenCounter } from "./token-counter.ts";

// Estimates of the tokens of each element of an LLM call. Providers report
// only the call's totals, so each element's size is counted with a generic
// tokenizer over the text it was sent as (the forms of `toModelMessages`)
// and the reported totals are split in proportion to the sizes.

// The sizes of a context's elements, in its order. A null part is not
// counted.
export type InputSizes = {
	system: number[];
	// 0 for a hosted tool, which is not counted.
	tools: number[];
	messages: (number | null)[][];
	// Whether something was sent whose size cannot be counted: a file that is
	// not text, a text attachment whose blob is gone, a compaction, or a hosted
	// tool (what the provider reads with it is part of the reported input).
	uncounted: boolean;
};

export type OutputPartSize = { tokens: number; reasoning: boolean };

export type OutputSizes = {
	parts: (OutputPartSize | null)[];
	// Whether the call wrote a part whose size cannot be counted (a file or a
	// compaction).
	uncounted: boolean;
};

export type SizeSource = {
	count: CountTokens;
	// The text of a blob, undefined when it is not stored.
	blobText(hash: string): string | undefined;
	// The sizes counted so far of the parts sent as they are, by
	// `contextPartKey`. Given when the contexts of one generation are counted one
	// after another, so that each part is counted once.
	known?: Map<string, PartSize>;
};

type PartSize = number | "uncounted" | null;

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function isCounted(value: number | null): value is number {
	return value !== null;
}

// The size of a part that is sent, in the form it is sent in.
function sentPartSize(
	role: MessageRole,
	part: ContentPart,
	source: SizeSource,
): PartSize {
	const { count } = source;
	switch (part.type) {
		case "text":
			return count(part.text);
		case "reasoning":
			// Without its text (sent encrypted), its size is not known.
			return part.text === "" ? null : count(part.text);
		case "tool-call":
			return (
				count(part.toolName) + count(JSON.stringify(sentToolCallInput(part)))
			);
		case "tool-result": {
			const body =
				part.body === undefined
					? undefined
					: source.blobText(part.body.blobHash);
			return sum(toolResultTexts(part, body).map(count));
		}
		case "file": {
			// Only a user message sends a text file as text.
			if (role !== "user" || !isTextAttachment(part)) return "uncounted";
			const text = source.blobText(part.blobHash);
			return text === undefined
				? "uncounted"
				: count(textAttachment(part, text));
		}
		case "compaction":
			// Sent encrypted.
			return "uncounted";
		case "source":
			// Never sent.
			return null;
	}
}

function messageSizes(
	message: ContextMessage,
	reader: ContextPartReader,
	source: SizeSource,
): { parts: (number | null)[]; uncounted: boolean } {
	const rendered = message.parts.map((part) => renderContextPart(part, reader));
	const sent = sentParts(message.role, rendered);
	const sizes = message.parts.map(({ ref, treatment }, index) => {
		const part = rendered[index];
		if (part === undefined || !sent[index]) return null;
		const key = treatment === undefined ? contextPartKey(ref) : undefined;
		const known = key === undefined ? undefined : source.known?.get(key);
		if (known !== undefined) return known;
		const size = sentPartSize(message.role, part, source);
		if (key !== undefined) source.known?.set(key, size);
		return size;
	});
	return {
		parts: sizes.map((size) => (size === "uncounted" ? null : size)),
		uncounted: sizes.includes("uncounted"),
	};
}

export function inputSizes(
	context: ModelContext,
	reader: ContextPartReader,
	source: SizeSource,
): InputSizes {
	const { count } = source;
	let uncounted = context.tools.some((tool) => tool.hosted !== undefined);
	const messages = context.messages.map((message) => {
		const sizes = messageSizes(message, reader, source);
		uncounted ||= sizes.uncounted;
		return sizes.parts;
	});
	return {
		system: context.system.map((section) => count(section.text)),
		tools: context.tools.map((tool) =>
			tool.hosted === undefined
				? count(tool.name) +
					count(tool.description) +
					count(JSON.stringify(tool.inputSchema))
				: 0,
		),
		messages,
		uncounted,
	};
}

// The size of all that is counted.
export function totalInputSize({
	system,
	tools,
	messages,
}: InputSizes): number {
	return sum([...system, ...tools, ...messages.flat().filter(isCounted)]);
}

export function storedBlobText(db: Db, hash: string): string | undefined {
	const blob = getBlob(db, hash);
	return blob === undefined ? undefined : new TextDecoder().decode(blob.data);
}

// The parts the call wrote (undefined: not found). Tool results are the
// tools' output, given to the next call as input, and sources are not
// written by the model.
export function outputSizes(
	parts: readonly (ContentPart | undefined)[],
	count: CountTokens,
): OutputSizes {
	let uncounted = false;
	const sizes = parts.map((part): OutputPartSize | null => {
		switch (part?.type) {
			case "text":
				return { tokens: count(part.text), reasoning: false };
			case "reasoning":
				return { tokens: count(part.text), reasoning: true };
			case "tool-call": {
				const input =
					typeof part.input === "string"
						? part.input
						: JSON.stringify(part.input);
				return {
					tokens: count(part.toolName) + count(input),
					reasoning: false,
				};
			}
			case "file":
			case "compaction":
				uncounted = true;
				return null;
			default:
				return null;
		}
	});
	return { parts: sizes, uncounted };
}

// Splits `total` in proportion to `sizes`, rounding by the largest remainder
// so that the shares add up to `total`. Undefined when the sizes add up to 0.
export function apportion(
	total: number,
	sizes: readonly number[],
): number[] | undefined {
	const whole = sum(sizes);
	if (whole === 0) return undefined;
	const items = sizes.map((size, index) => {
		const share = Math.floor((size * total) / whole);
		return { index, share, remainder: size * total - share * whole };
	});
	let left = total - sum(items.map((item) => item.share));
	const byRemainder = [...items].sort(
		(a, b) => b.remainder - a.remainder || a.index - b.index,
	);
	for (const item of byRemainder) {
		if (left <= 0) break;
		item.share += 1;
		left -= 1;
	}
	return items.map((item) => item.share);
}

// Takes the values of a flat list in the order of a nested structure.
function taker<T>(values: readonly T[]): () => T {
	let next = 0;
	return () => {
		const value = values[next++];
		if (value === undefined) throw new Error("Not enough values");
		return value;
	};
}

// Scales the sizes to the reported input tokens when everything sent is
// counted, and fills `cachedTokens` with the reported cached input tokens
// from the start of the prompt: the tools, the system sections, then the
// message parts.
export function allocateInputTokens(
	sizes: InputSizes,
	usage: GenerationUsage | undefined,
): LlmCallInputTokens {
	const counted = [
		...sizes.tools,
		...sizes.system,
		...sizes.messages.flatMap((parts) => parts.filter(isCounted)),
	];
	const reported = usage?.inputTokens;
	let tokens = counted;
	let scaled = false;
	let unattributed: number | null = null;
	if (reported !== undefined) {
		if (sizes.uncounted) {
			unattributed = Math.max(0, reported - sum(counted));
		} else {
			scaled = true;
			const shares = apportion(reported, counted);
			tokens = shares ?? counted.map(() => 0);
			unattributed = shares === undefined ? reported : 0;
		}
	}
	let cached = Math.max(0, usage?.cachedInputTokens ?? 0);
	const take = taker(
		tokens.map((value): TokenEstimate => {
			const cachedTokens = Math.min(value, cached);
			cached -= cachedTokens;
			return { tokens: value, cachedTokens };
		}),
	);
	const tools = sizes.tools.map(take);
	const system = sizes.system.map(take);
	const messages = sizes.messages.map((parts) => ({
		parts: parts.map((size) => (size === null ? null : take())),
	}));
	return { scaled, unattributed, system, tools, messages };
}

// Scales the sizes to the reported output tokens. Reported reasoning tokens
// (part of the output tokens) go to the reasoning parts and the rest to the
// other parts. The size of a reasoning part without text (hidden reasoning)
// is not known: it takes the reasoning tokens when it is the only one, else
// it is not counted. Reasoning tokens no part takes are unattributed.
export function allocateOutputTokens(
	sizes: OutputSizes,
	usage: GenerationUsage | undefined,
): Omit<LlmCallOutputTokens, "start"> {
	const isHidden = (size: OutputPartSize | null) =>
		size?.reasoning === true && size.tokens === 0;
	const counted = sizes.parts.map((size) =>
		size === null || isHidden(size) ? null : size.tokens,
	);
	const reported = usage?.outputTokens;
	if (reported === undefined) {
		return { scaled: false, unattributed: null, parts: counted };
	}
	if (sizes.uncounted) {
		return {
			scaled: false,
			unattributed: Math.max(0, reported - sum(counted.filter(isCounted))),
			parts: counted,
		};
	}
	const parts = counted.map((size): number | null =>
		size === null ? null : 0,
	);
	let unattributed = 0;
	const assign = (total: number, reasoning: boolean | undefined) => {
		const indices = sizes.parts.flatMap((size, index) =>
			size !== null &&
			!isHidden(size) &&
			(reasoning === undefined || size.reasoning === reasoning)
				? [index]
				: [],
		);
		const shares = apportion(
			total,
			indices.map((index) => sizes.parts[index]?.tokens ?? 0),
		);
		if (shares === undefined) {
			unattributed += total;
			return;
		}
		indices.forEach((index, i) => {
			parts[index] = shares[i] ?? 0;
		});
	};
	if (usage?.reasoningTokens === undefined) {
		assign(reported, undefined);
	} else {
		const reasoning = Math.min(Math.max(0, usage.reasoningTokens), reported);
		const reasoningParts = sizes.parts.flatMap((size, index) =>
			size?.reasoning ? [{ size, index }] : [],
		);
		const [only] = reasoningParts;
		if (
			reasoning > 0 &&
			reasoningParts.length === 1 &&
			only !== undefined &&
			isHidden(only.size)
		) {
			parts[only.index] = reasoning;
		} else {
			assign(reasoning, true);
		}
		assign(reported - reasoning, false);
	}
	return { scaled: true, unattributed, parts };
}

// The estimates of a stored LLM call (the context and output read as
// `getResolvedLlmCallContext` reads them), computed on each request.
// Undefined when the generation or the call does not exist.
export async function getLlmCallTokens(
	db: Db,
	generationId: string,
	call: number,
): Promise<LlmCallTokens | undefined> {
	const generation = getGeneration(db, generationId);
	if (generation === undefined) return undefined;
	const record = getLlmCall(db, generationId, call);
	if (record === undefined) return undefined;
	const count = await loadTokenCounter();
	const reader = storedContextReader(db, generation, record.context);
	const texts = new Map<string, string | undefined>();
	const source: SizeSource = {
		count,
		blobText: (hash) => {
			if (!texts.has(hash)) texts.set(hash, storedBlobText(db, hash));
			return texts.get(hash);
		},
	};
	const input = allocateInputTokens(
		inputSizes(record.context, reader, source),
		record.usage,
	);
	const { outputStart, outputEnd } = record;
	const content = outputEnd === undefined ? undefined : reader.output();
	if (outputEnd === undefined || content === undefined) {
		return { input, output: null };
	}
	const parts = Array.from(
		{ length: Math.max(0, outputEnd - outputStart) },
		(_, index) => content[outputStart + index],
	);
	return {
		input,
		output: {
			start: outputStart,
			...allocateOutputTokens(outputSizes(parts, count), record.usage),
		},
	};
}
