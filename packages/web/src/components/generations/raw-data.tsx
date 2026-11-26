import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import { prettyJson } from "../../lib/generation-details.ts";
import { generationRawQuery } from "../../lib/queries.ts";
import { Button } from "../ui/button.tsx";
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
	stepCount,
	onChange,
}: {
	step: number;
	stepCount: number;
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
					{Array.from({ length: stepCount }, (_, index) => (
						// Steps are only appended.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						<SelectItem key={index} value={String(index)}>
							{`Step ${index + 1} of ${stepCount}`}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

// The raw data of one step (LLM call); a step can be chosen when the
// generation has more than one.
export function RawData({
	generationId,
	stepCount,
}: {
	generationId: string;
	stepCount: number;
}) {
	const [step, setStep] = useState(0);
	return (
		<div className="flex flex-col gap-4">
			{stepCount >= 2 && (
				<StepSelect step={step} stepCount={stepCount} onChange={setStep} />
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
	const [chunkView, setChunkView] = useState<"joined" | "list">("joined");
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
				<div className="flex items-center justify-between gap-2">
					<h3 className="text-xs font-medium">
						Response chunks ({responseChunks.length})
					</h3>
					<div className="flex gap-1">
						<Button
							type="button"
							size="xs"
							variant={chunkView === "joined" ? "secondary" : "ghost"}
							aria-pressed={chunkView === "joined"}
							onClick={() => setChunkView("joined")}
						>
							Joined
						</Button>
						<Button
							type="button"
							size="xs"
							variant={chunkView === "list" ? "secondary" : "ghost"}
							aria-pressed={chunkView === "list"}
							onClick={() => setChunkView("list")}
						>
							List
						</Button>
					</div>
				</div>
				{responseChunks.length === 0 ? (
					<Status>No chunks recorded.</Status>
				) : chunkView === "joined" ? (
					<JsonView
						label="Response"
						value={responseChunks.map((chunk) => chunk.data).join("")}
					/>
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
