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

// The output positions a step wrote: an LLM call's range (to the end of the
// output while it has no end) and the results of the tools it asked for, or
// the prefetch's tool calls and results.
function stepOutputPositions(step: GenerationStep, length: number): number[] {
	const positions: number[] = [];
	if (step.kind === "llm") {
		const end = step.llmCall.outputEnd ?? length;
		for (let i = step.llmCall.outputStart; i < end; i++) positions.push(i);
	}
	for (const run of step.toolRuns) {
		if (step.kind === "prefetch") positions.push(run.callPart);
		if (run.resultPart !== null) positions.push(run.resultPart);
	}
	return [...new Set(positions)]
		.filter((position) => position >= 0 && position < length)
		.sort((a, b) => a - b);
}

// The parts of the generation's output that the step wrote, in their order
// there.
export function stepOutput<T>(output: readonly T[], step: GenerationStep): T[] {
	return stepOutputPositions(step, output.length).flatMap((position) => {
		const part = output[position];
		return part === undefined ? [] : [part];
	});
}

// The step's name in the step picker: its number with "URL prefetch", the LLM
// call's finish reason or "running" while it has neither.
export function stepLabel(step: GenerationStep): string {
	const name = `Step ${step.number}`;
	if (step.kind === "prefetch") return `${name} · URL prefetch`;
	const { finishReason, finishedAt } = step.llmCall;
	if (finishReason !== null) return `${name} · ${finishReason}`;
	return finishedAt === null ? `${name} · running` : name;
}
