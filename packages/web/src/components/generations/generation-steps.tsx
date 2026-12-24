import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId } from "react";
import type { GenerationSnapshot } from "../../lib/api-types.ts";
import {
	type GenerationStep,
	generationSteps,
	previousCallStep,
	stepLabel,
} from "../../lib/generation-steps.ts";
import { generationTokensQuery } from "../../lib/queries.ts";
import {
	inputTokenSummary,
	outputTokenSummary,
} from "../../lib/token-estimates.ts";
import { Placeholder } from "../common/page.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx";
import { CallInput } from "./generation-input.tsx";
import { StepOutput } from "./generation-output.tsx";
import { StepRawData } from "./raw-data.tsx";

export type StepView = "step" | "raw";

type StepsGeneration = Pick<
	GenerationSnapshot,
	"id" | "status" | "output" | "llmCalls" | "toolRuns"
>;

function StepPicker({
	steps,
	step,
	onChange,
}: {
	steps: GenerationStep[];
	step: GenerationStep;
	onChange: (number: number) => void;
}) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs font-medium">
				Step
			</label>
			<Select
				value={String(step.number)}
				onValueChange={(value) => onChange(Number(value))}
			>
				<SelectTrigger id={id} size="sm">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{steps.map((item) => (
						<SelectItem key={item.number} value={String(item.number)}>
							{stepLabel(item)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

// A part of the step under its heading, with what `summary` tells beside it.
function Section({
	heading,
	summary,
	children,
}: {
	heading: string;
	summary?: string | null;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-baseline gap-x-2">
				<h3 className="text-xs font-semibold text-muted-foreground">
					{heading}
				</h3>
				{summary != null && (
					<p className="text-xs text-muted-foreground">{summary}</p>
				)}
			</div>
			{children}
		</div>
	);
}

// The step's input (its LLM call's context) above its output.
function StepDetails({
	generation,
	steps,
	step,
	onOpenRaw,
}: {
	generation: StepsGeneration;
	steps: GenerationStep[];
	step: GenerationStep;
	onOpenRaw: () => void;
}) {
	if (step.kind === "llm") {
		return (
			<CallStepDetails
				generation={generation}
				steps={steps}
				step={step}
				onOpenRaw={onOpenRaw}
			/>
		);
	}
	return (
		<div className="flex flex-col gap-4">
			<Section heading="Input">
				<Placeholder>
					No input: the app fetched the URLs in the user message before calling
					the LLM.
				</Placeholder>
			</Section>
			<Section heading="Output">
				<StepOutput generation={generation} step={step} />
			</Section>
		</div>
	);
}

// An LLM call's step, with the estimated tokens of its elements, fetched
// next to its context; the step is shown without them when they cannot be
// loaded.
function CallStepDetails({
	generation,
	steps,
	step,
	onOpenRaw,
}: {
	generation: StepsGeneration;
	steps: GenerationStep[];
	step: Extract<GenerationStep, { kind: "llm" }>;
	onOpenRaw: () => void;
}) {
	const previous = previousCallStep(steps, step);
	const { llmCall } = step;
	const tokens = useQuery(generationTokensQuery(generation.id, llmCall));
	const output = tokens.data?.output;
	return (
		<div className="flex flex-col gap-4">
			<Section
				heading="Input"
				summary={
					tokens.isError
						? "Token counts could not be loaded."
						: tokens.data === undefined
							? null
							: inputTokenSummary(tokens.data.input, llmCall.usage).join(" · ")
				}
			>
				<CallInput
					generationId={generation.id}
					call={llmCall.call}
					previous={
						previous === null
							? null
							: { call: previous.llmCall.call, stepNumber: previous.number }
					}
					tokens={tokens.data?.input}
				/>
			</Section>
			<Section
				heading="Output"
				summary={
					output == null || generation.output === null
						? null
						: outputTokenSummary(output, llmCall.usage, generation.output).join(
								" · ",
							)
				}
			>
				<StepOutput
					generation={generation}
					step={step}
					onOpenRaw={onOpenRaw}
					tokens={output}
				/>
			</Section>
		</div>
	);
}

// The generation's steps, one at a time: `chosenStep` (a step number), or the
// last step while none is chosen, so that a running generation's new steps
// are followed. `view` tells whether the step itself or its raw data is shown.
export function GenerationSteps({
	generation,
	chosenStep,
	onChooseStep,
	view,
	onViewChange,
}: {
	generation: StepsGeneration;
	chosenStep: number | null;
	onChooseStep: (number: number) => void;
	view: StepView;
	onViewChange: (view: StepView) => void;
}) {
	const steps = generationSteps(generation);
	const step = steps.find((item) => item.number === chosenStep) ?? steps.at(-1);
	if (step === undefined) {
		return (
			<Placeholder>
				{generation.status === "running"
					? "The first LLM call has not started yet."
					: "The generation ended before calling the LLM."}
			</Placeholder>
		);
	}
	return (
		<div className="flex flex-col gap-3">
			{steps.length >= 2 && (
				<StepPicker steps={steps} step={step} onChange={onChooseStep} />
			)}
			<Tabs
				value={view}
				onValueChange={(value) =>
					onViewChange(value === "raw" ? "raw" : "step")
				}
			>
				<TabsList variant="line">
					<TabsTrigger value="step">Step</TabsTrigger>
					<TabsTrigger value="raw">Raw data</TabsTrigger>
				</TabsList>
				{/* Mounted, and so fetched, only when the tab is opened. */}
				<TabsContent value="step">
					<StepDetails
						// Folds start closed again on another step.
						key={step.number}
						generation={generation}
						steps={steps}
						step={step}
						onOpenRaw={() => onViewChange("raw")}
					/>
				</TabsContent>
				<TabsContent value="raw">
					<StepRawData generationId={generation.id} step={step} />
				</TabsContent>
			</Tabs>
		</div>
	);
}
