import type { GenerationSnapshot } from "../../lib/api-types.ts";
import { ContentParts } from "./content-parts.tsx";
import { Status } from "./json-view.tsx";

// The output parts recorded when the generation finished, as plain text.
export function GenerationOutput({
	generation,
}: {
	generation: Pick<GenerationSnapshot, "status" | "output">;
}) {
	if (generation.status === "running") {
		return (
			<Status>
				The generation is running. The output is shown here once it finishes.
			</Status>
		);
	}
	const { output } = generation;
	if (output === null) {
		return (
			<Status>
				No output was recorded for this generation. See the response chunks in
				Raw data for what the provider returned.
			</Status>
		);
	}
	if (output.length === 0) return <Status>The output is empty.</Status>;
	return (
		<ol aria-label="Output" className="flex flex-col gap-2">
			<ContentParts parts={output} />
		</ol>
	);
}
