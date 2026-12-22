import type {
	LlmCall,
	ModelContext,
	ModelContextMessage,
	ModelContextPart,
	ToolRun,
} from "./api-types.ts";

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
export function stepOutputPositions(
	step: GenerationStep,
	length: number,
): number[] {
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

// The step of the LLM call before the step's own, whose context its input is
// compared with; null for the prefetch and the first LLM call.
export function previousCallStep(
	steps: readonly GenerationStep[],
	step: GenerationStep,
): Extract<GenerationStep, { kind: "llm" }> | null {
	if (step.kind !== "llm") return null;
	const call = step.llmCall.call - 1;
	for (const other of steps) {
		if (other.kind === "llm" && other.llmCall.call === call) return other;
	}
	return null;
}

function count(n: number, noun: string): string {
	return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// The name of the folded messages and parts an LLM call's context shares with
// the previous call's, e.g. "Same as step 2 (3 messages, 2 parts)".
export function sameAsStepLabel(
	stepNumber: number,
	overlap: Pick<ContextOverlap, "sameMessages" | "sameParts">,
): string {
	const counts = [
		overlap.sameMessages > 0 ? count(overlap.sameMessages, "message") : null,
		overlap.sameParts > 0 ? count(overlap.sameParts, "part") : null,
	].filter((value) => value !== null);
	return `Same as step ${stepNumber} (${counts.join(", ")})`;
}

// What an LLM call's context shares with the previous call's, comparing the
// parts' references and treatments, never what they resolve to.
export type ContextOverlap = {
	sameSystem: boolean;
	sameTools: boolean;
	// Messages equal from the start.
	sameMessages: number;
	// Parts equal from the start in the message after those, when both
	// contexts have it with the same role and message.
	sameParts: number;
};

function jsonEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a)) {
		return (
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => jsonEqual(item, b[index]))
		);
	}
	if (
		typeof a !== "object" ||
		a === null ||
		typeof b !== "object" ||
		b === null ||
		Array.isArray(b)
	) {
		return false;
	}
	const aEntries = Object.entries(a).filter(([, value]) => value !== undefined);
	const bEntries = Object.entries(b).filter(([, value]) => value !== undefined);
	if (aEntries.length !== bEntries.length) return false;
	const bValues = new Map(bEntries);
	return aEntries.every(
		([key, value]) => bValues.has(key) && jsonEqual(value, bValues.get(key)),
	);
}

function samePart(a: ModelContextPart, b: ModelContextPart): boolean {
	return jsonEqual(a.ref, b.ref) && jsonEqual(a.treatment, b.treatment);
}

function sameMessageHead(
	a: ModelContextMessage,
	b: ModelContextMessage,
): boolean {
	return a.role === b.role && a.messageId === b.messageId;
}

function samePartCount(
	a: readonly ModelContextPart[],
	b: readonly ModelContextPart[],
): number {
	let count = 0;
	while (count < a.length && count < b.length) {
		const x = a[count];
		const y = b[count];
		if (x === undefined || y === undefined || !samePart(x, y)) break;
		count++;
	}
	return count;
}

export function contextOverlap(
	previous: ModelContext,
	current: ModelContext,
): ContextOverlap {
	const sameSystem = jsonEqual(previous.system, current.system);
	const sameTools = jsonEqual(previous.tools, current.tools);
	let sameMessages = 0;
	let sameParts = 0;
	for (;;) {
		const a = previous.messages[sameMessages];
		const b = current.messages[sameMessages];
		if (a === undefined || b === undefined || !sameMessageHead(a, b)) break;
		const count = samePartCount(a.parts, b.parts);
		if (count === a.parts.length && count === b.parts.length) {
			sameMessages++;
			continue;
		}
		sameParts = count;
		break;
	}
	return { sameSystem, sameTools, sameMessages, sameParts };
}
