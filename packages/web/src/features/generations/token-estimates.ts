import type {
	ContentPart,
	LlmCall,
	LlmCallTokens,
	ModelContextMessage,
	TokenEstimate,
} from "../../api/types.ts";
import { displayItems } from "../tools/tool-parts.ts";
import {
	type GenerationStep,
	stepOutputPositions,
} from "./generation-steps.ts";

type InputTokens = LlmCallTokens["input"];
type OutputTokens = NonNullable<LlmCallTokens["output"]>;
type Usage = LlmCall["usage"];

// The estimates of parts shown together, in the order of `parts`, with
// those of the tool results the tool calls among them find by their ID.
export type PartTokens = {
	parts: readonly (TokenEstimate | null)[];
	results: ReadonlyMap<string, TokenEstimate>;
};

// The sum of the counted estimates; null when none is counted.
export function sumTokens(
	estimates: readonly (TokenEstimate | null | undefined)[],
): TokenEstimate | null {
	const counted = estimates.filter((estimate) => estimate != null);
	if (counted.length === 0) return null;
	return {
		tokens: counted.reduce((total, estimate) => total + estimate.tokens, 0),
		cachedTokens: counted.reduce(
			(total, estimate) => total + estimate.cachedTokens,
			0,
		),
	};
}

export type CacheMark =
	| { kind: "all" }
	| { kind: "some"; cachedTokens: number }
	| null;

export function cacheMark(estimate: TokenEstimate): CacheMark {
	if (estimate.cachedTokens <= 0) return null;
	if (estimate.cachedTokens >= estimate.tokens) return { kind: "all" };
	return { kind: "some", cachedTokens: estimate.cachedTokens };
}

function tokenCount(value: number, noun = "token"): string {
	return `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
}

// e.g. "1,234 tokens", "12 tokens · cached", "1,234 tokens · 200 cached".
export function formatTokenEstimate(estimate: TokenEstimate): string {
	const text = tokenCount(estimate.tokens);
	const mark = cacheMark(estimate);
	if (mark === null) return text;
	if (mark.kind === "all") return `${text} · cached`;
	return `${text} · ${mark.cachedTokens.toLocaleString()} cached`;
}

// A context message's part estimates (`estimates`, in the order of its
// parts; undefined when there are none).
export function messagePartTokens(
	message: ModelContextMessage,
	estimates: readonly (TokenEstimate | null)[] | undefined,
): PartTokens {
	const parts = message.parts.map((_, index) => estimates?.[index] ?? null);
	const results = new Map<string, TokenEstimate>();
	message.parts.forEach(({ part }, index) => {
		const estimate = parts[index];
		if (part?.type !== "tool-result" || estimate == null) return;
		if (!results.has(part.toolCallId)) results.set(part.toolCallId, estimate);
	});
	return { parts, results };
}

// The estimates of the parts from `start` to `end`, the results kept.
export function slicePartTokens(
	tokens: PartTokens,
	start: number,
	end?: number,
): PartTokens {
	return { parts: tokens.parts.slice(start, end), results: tokens.results };
}

// Whether a heading's total is that of the only item below it, which then does
// not repeat it. A tool call and its result are one item, and parts that were
// not sent are none.
export function isSoleMessageItem(
	parts: readonly ModelContextMessage["parts"][number][],
): boolean {
	const sent = parts.filter(({ treatment }) => treatment?.type !== "omitted");
	const found = sent.flatMap(({ part }) => (part === null ? [] : [part]));
	const missing = sent.length - found.length;
	return displayItems(found).length + missing === 1;
}

// The same for a step's output, whose heading gives the reported tokens: not
// when some of them are not broken down.
export function isSoleOutputItem(
	parts: readonly ContentPart[],
	output: OutputTokens,
): boolean {
	return displayItems(parts).length === 1 && (output.unattributed ?? 0) === 0;
}

// The total of the messages and parts folded under "Same as step N": the
// first `sameMessages` messages and the first `sameParts` parts of the next.
export function foldedMessageTokens(
	messages: InputTokens["messages"],
	sameMessages: number,
	sameParts: number,
): TokenEstimate | null {
	return sumTokens([
		...messages.slice(0, sameMessages).flatMap((message) => message.parts),
		...(messages[sameMessages]?.parts.slice(0, sameParts) ?? []),
	]);
}

const ESTIMATED_NOTE = "estimated with a generic tokenizer";

function unattributedNote(input: { scaled: boolean; unattributed: number }) {
	const text = `${tokenCount(input.unattributed)} not broken down`;
	// Without scaling, what is left out are the parts that cannot be counted.
	return input.scaled ? text : `${text} (files)`;
}

// What the input heading tells: the input tokens (reported, else the sum of
// the estimates), the cached ones, and notes on the estimates.
export function inputTokenSummary(input: InputTokens, usage: Usage): string[] {
	const estimated = sumTokens([
		...input.system,
		...input.tools,
		...input.messages.flatMap((message) => message.parts),
	]);
	const items = [tokenCount(usage?.inputTokens ?? estimated?.tokens ?? 0)];
	const cached = usage?.cachedInputTokens ?? 0;
	if (cached > 0) items.push(`${cached.toLocaleString()} cached`);
	if (!input.scaled) items.push(ESTIMATED_NOTE);
	const { unattributed } = input;
	if (unattributed !== null && unattributed > 0) {
		items.push(unattributedNote({ scaled: input.scaled, unattributed }));
	}
	return items;
}

// What the output heading tells: the output tokens (reported, else the sum of
// the estimates) and the reasoning tokens reported, with notes on the
// estimates. `generationOutput` is the generation's output, where the call's
// parts start at `output.start`.
export function outputTokenSummary(
	output: OutputTokens,
	usage: Usage,
	generationOutput: readonly ContentPart[],
): string[] {
	const estimated = output.parts.reduce<number>(
		(total, value) => total + (value ?? 0),
		0,
	);
	const items = [tokenCount(usage?.outputTokens ?? estimated)];
	const reasoning = usage?.reasoningTokens;
	// Some providers report 0 for models that do not reason.
	if (reasoning !== undefined && reasoning > 0) {
		items.push(`${reasoning.toLocaleString()} reasoning`);
	}
	if (!output.scaled) items.push(ESTIMATED_NOTE);
	const { unattributed } = output;
	if (unattributed !== null && unattributed > 0) {
		const written = generationOutput.slice(
			output.start,
			output.start + output.parts.length,
		);
		const hiddenReasoning =
			output.scaled &&
			(reasoning ?? 0) > 0 &&
			!written.some(
				(part, index) =>
					part.type === "reasoning" && output.parts[index] != null,
			);
		items.push(
			hiddenReasoning
				? `${tokenCount(unattributed, "reasoning token")} without reasoning text`
				: unattributedNote({ scaled: output.scaled, unattributed }),
		);
	}
	return items;
}

// The estimates of the output parts a step shows (`stepOutput`), in their
// order; undefined without estimates of the call's output. Parts outside the
// call's range (the results of the tools it asked for) are not counted.
export function stepOutputTokens(
	step: GenerationStep,
	outputLength: number,
	output: OutputTokens | null | undefined,
): PartTokens | undefined {
	if (output == null) return undefined;
	const parts = stepOutputPositions(step, outputLength).map(
		(position): TokenEstimate | null => {
			const value =
				position < output.start ? null : output.parts[position - output.start];
			return value == null ? null : { tokens: value, cachedTokens: 0 };
		},
	);
	return { parts, results: new Map() };
}
