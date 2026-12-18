import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import { prettyJson } from "../../lib/generation-details.ts";
import { generationRawQuery } from "../../lib/queries.ts";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { JsonView, Status } from "./json-view.tsx";

function StepSelect({
	step,
	steps,
	onChange,
}: {
	step: number;
	// The indexes of the steps that can be chosen.
	steps: readonly number[];
	onChange: (step: number) => void;
}) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs font-medium">
				Step
			</label>
			<Select
				value={String(step)}
				onValueChange={(value) => onChange(Number(value))}
			>
				<SelectTrigger id={id} size="sm" className="w-32">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{steps.map((index, position) => (
						<SelectItem key={index} value={String(index)}>
							{`Step ${position + 1} of ${steps.length}`}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

// The raw data of one LLM call; `steps` are the indexes of the steps that
// made one. A call can be chosen when there is more than one. Nothing is
// fetched until there is one.
export function RawData({
	generationId,
	steps,
}: {
	generationId: string;
	steps: readonly number[];
}) {
	const [chosen, setStep] = useState<number | null>(null);
	const first = steps[0];
	if (first === undefined) return <Status>No LLM calls recorded.</Status>;
	const step = chosen !== null && steps.includes(chosen) ? chosen : first;
	return (
		<div className="flex flex-col gap-4">
			{steps.length >= 2 && (
				<StepSelect step={step} steps={steps} onChange={setStep} />
			)}
			<StepRawData generationId={generationId} step={step} />
		</div>
	);
}

function StepRawData({
	generationId,
	step,
}: {
	generationId: string;
	step: number;
}) {
	const raw = useQuery({
		...generationRawQuery(generationId, step),
		staleTime: 0,
	});
	if (raw.isPending) return <Status>Loading...</Status>;
	if (raw.isError) {
		return (
			<Status>{`Failed to load the raw data: ${errorMessage(raw.error)}`}</Status>
		);
	}
	const { requestBody, responseChunks } = raw.data;
	return (
		<div className="flex flex-col gap-4">
			<section className="flex flex-col gap-2">
				<h3 className="text-xs font-medium">Request body</h3>
				{requestBody === null ? (
					<Status>Not recorded.</Status>
				) : (
					<JsonView label="Request body" value={prettyJson(requestBody)} />
				)}
			</section>
			<section className="flex flex-col gap-2">
				<h3 className="text-xs font-medium">
					Response chunks ({responseChunks.length})
				</h3>
				{responseChunks.length === 0 ? (
					<Status>No chunks recorded.</Status>
				) : (
					<ol aria-label="Response chunks" className="flex flex-col gap-2">
						{responseChunks.map((chunk, index) => (
							// Chunks never change order.
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							<li key={index} className="flex flex-col gap-1">
								<span className="text-xs text-muted-foreground">
									#{index + 1} · {chunk.t} ms
								</span>
								<JsonView label={`Chunk ${index + 1}`} value={chunk.data} />
							</li>
						))}
					</ol>
				)}
			</section>
		</div>
	);
}
