import type { LlmCall, ToolRun } from "./api-types.ts";

// A step of a generation: the URL prefetch (the tool runs without an LLM
// call) or an LLM call with the tool runs it asked for. Numbered from 1.
export type GenerationStep =
	| { kind: "prefetch"; number: number; toolRuns: [ToolRun, ...ToolRun[]] }
	| { kind: "llm"; number: number; llmCall: LlmCall; toolRuns: ToolRun[] };

// The prefetch comes first when there is one, then each LLM call in order.
export function generationSteps(generation: {
	llmCalls: readonly LlmCall[];
	toolRuns: readonly ToolRun[];
}): GenerationStep[] {
	const { llmCalls, toolRuns } = generation;
	const steps: GenerationStep[] = [];
	const [first, ...rest] = toolRuns.filter((run) => run.call === null);
	if (first !== undefined) {
		steps.push({ kind: "prefetch", number: 1, toolRuns: [first, ...rest] });
	}
	for (const llmCall of llmCalls) {
		steps.push({
			kind: "llm",
			number: steps.length + 1,
			llmCall,
			toolRuns: toolRuns.filter((run) => run.call === llmCall.call),
		});
	}
	return steps;
}
