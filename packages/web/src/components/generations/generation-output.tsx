import type { GenerationSnapshot } from "../../lib/api-types.ts";
import { type GenerationStep, stepOutput } from "../../lib/generation-steps.ts";
import { Button } from "../ui/button.tsx";
import { ContentParts } from "./content-parts.tsx";
import { Status } from "./json-view.tsx";

// The output parts a step wrote, as plain text, cut from those recorded when
// the generation finished. Until then, or when none were recorded, says so
// and offers `onOpenRaw` (given for steps with raw data).
export function StepOutput({
	generation,
	step,
	onOpenRaw,
}: {
	generation: Pick<GenerationSnapshot, "status" | "output">;
	step: GenerationStep;
	onOpenRaw?: () => void;
}) {
	const { output } = generation;
	if (output === null) {
		const running = generation.status === "running";
		return (
			<div className="flex flex-col items-start gap-2">
				<Status>
					{running
						? "The generation is running. The output is shown here once it finishes."
						: "No output was recorded for this generation."}
					{onOpenRaw !== undefined &&
						(running
							? " Raw data has the response chunks received so far."
							: " See the response chunks in Raw data for what the provider returned.")}
				</Status>
				{onOpenRaw !== undefined && (
					<Button type="button" variant="outline" size="xs" onClick={onOpenRaw}>
						Open Raw data
					</Button>
				)}
			</div>
		);
	}
	const parts = stepOutput(output, step);
	if (parts.length === 0) return <Status>This step wrote no output.</Status>;
	return (
		<ol aria-label="Output" className="flex flex-col gap-2">
			<ContentParts parts={parts} />
		</ol>
	);
}
