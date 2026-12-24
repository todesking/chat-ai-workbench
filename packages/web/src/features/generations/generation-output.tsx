import type { GenerationSnapshot, LlmCallTokens } from "../../api/types.ts";
import { Placeholder } from "../../components/common/page.tsx";
import { Button } from "../../components/ui/button.tsx";
import { ContentParts } from "./content-parts.tsx";
import { type GenerationStep, stepOutput } from "./generation-steps.ts";
import { isSoleOutputItem, stepOutputTokens } from "./token-estimates.ts";

// The output parts a step wrote, as plain text, cut from those recorded when
// the generation finished. Until then, or when none were recorded, says so
// and offers `onOpenRaw` (given for steps with raw data). With `tokens`, the
// estimates of the step's LLM call's output, the parts it wrote show their
// estimated tokens, but for an only part whose tokens are the step's.
export function StepOutput({
	generation,
	step,
	onOpenRaw,
	tokens,
}: {
	generation: Pick<GenerationSnapshot, "status" | "output">;
	step: GenerationStep;
	onOpenRaw?: () => void;
	tokens?: LlmCallTokens["output"];
}) {
	const { output } = generation;
	if (output === null) {
		const running = generation.status === "running";
		return (
			<div className="flex flex-col items-start gap-2">
				<Placeholder>
					{running
						? "The generation is running. The output is shown here once it finishes."
						: "No output was recorded for this generation."}
					{onOpenRaw !== undefined &&
						(running
							? " Raw data has the response chunks received so far."
							: " See the response chunks in Raw data for what the provider returned.")}
				</Placeholder>
				{onOpenRaw !== undefined && (
					<Button type="button" variant="outline" size="xs" onClick={onOpenRaw}>
						Open Raw data
					</Button>
				)}
			</div>
		);
	}
	const parts = stepOutput(output, step);
	if (parts.length === 0) {
		return <Placeholder>This step wrote no output.</Placeholder>;
	}
	return (
		<ol aria-label="Output" className="flex flex-col gap-2">
			<ContentParts
				parts={parts}
				tokens={stepOutputTokens(step, output.length, tokens)}
				totalAbove={tokens != null && isSoleOutputItem(parts, tokens)}
			/>
		</ol>
	);
}
