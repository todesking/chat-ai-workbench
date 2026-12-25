import type {
	ContentPart,
	LlmCall,
	LlmCallTokens,
	ModelContextMessage,
	TokenEstimate,
} from "../../api/types.ts";
import { sumTokens, tokenCount } from "../tools/token-estimate.ts";
import { displayItems } from "../tools/tool-parts.ts";
import {
	type GenerationStep,
	stepOutputPositions,
} from "./generation-steps.ts";
import { isPartSent } from "./model-context.ts";

type InputTokens = LlmCallTokens["input"];
type OutputTokens = NonNullable<LlmCallTokens["output"]>;
type Usage = LlmCall["usage"];

// The estimates of parts shown together, in the order of `parts`, with
// those of the tool results the tool calls among them find by their ID.
export type PartTokens = {
	parts: readonly (TokenEstimate | null)[];
	results: ReadonlyMap<string, TokenEstimate>;
};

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
	const sent = parts.filter(isPartSent);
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

// `uncounted` names what cannot be counted, which is what is left out when the
// estimates are not scaled.
function unattributedNote(
	{ scaled, unattributed }: { scaled: boolean; unattributed: number },
	uncounted: string,
) {
	const text = `${tokenCount(unattributed)} not broken down`;
	return scaled ? text : `${text} (${uncounted})`;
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
		items.push(
			unattributedNote(
				{ scaled: input.scaled, unattributed },
				"files, hosted tools or compacted history",
			),
		);
	}
	return items;
}

function uncountedOutput(written: readonly ContentPart[]): string {
	const has = (type: ContentPart["type"]) =>
		written.some((part) => part.type === type);
	if (!has("compaction")) return "files";
	return has("file") ? "files and compacted history" : "compacted history";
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
				: unattributedNote(
						{ scaled: output.scaled, unattributed },
						uncountedOutput(written),
					),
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
