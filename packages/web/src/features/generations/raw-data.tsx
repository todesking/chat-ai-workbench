import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../../api/client.ts";
import { generationRawQuery } from "../../api/queries.ts";
import type { GenerationRaw } from "../../api/types.ts";
import { JsonView } from "../../components/common/json-view.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { Placeholder } from "../../components/common/page.tsx";
import { prettyJson } from "../../lib/format.ts";
import type { GenerationStep } from "./generation-steps.ts";

// The raw data of a step's LLM call; the prefetch has none.
export function StepRawData({
	generationId,
	step,
}: {
	generationId: string;
	step: GenerationStep;
}) {
	if (step.kind === "prefetch") {
		return (
			<Placeholder>
				The URL prefetch made no LLM call, so it has no raw data.
			</Placeholder>
		);
	}
	return <CallRawData generationId={generationId} call={step.llmCall.call} />;
}

function CallRawData({
	generationId,
	call,
}: {
	generationId: string;
	call: number;
}) {
	const raw = useQuery({
		...generationRawQuery(generationId, call),
		staleTime: 0,
	});
	if (raw.isPending) return <Placeholder>Loading...</Placeholder>;
	if (raw.data === undefined) {
		return (
			<Placeholder>{`Failed to load the raw data: ${errorMessage(raw.error)}`}</Placeholder>
		);
	}
	const { requestBody, attempts } = raw.data;
	return (
		<div className="flex flex-col gap-4">
			<LoadError message="Failed to load the raw data" error={raw.error} />
			<section className="flex flex-col gap-2">
				<h3 className="text-xs font-medium">Request body</h3>
				{requestBody === null ? (
					<Placeholder>Not recorded.</Placeholder>
				) : (
					<JsonView label="Request body" value={prettyJson(requestBody)} />
				)}
			</section>
			{attempts.length <= 1 ? (
				<ResponseChunks chunks={attempts[0]?.responseChunks ?? []} />
			) : (
				// The chunks of each attempt under a heading of its own.
				attempts.map((attempt, index) => (
					<ResponseChunks
						// Attempts are only appended.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						key={index}
						attempt={{ number: index + 1, of: attempts.length }}
						chunks={attempt.responseChunks}
					/>
				))
			)}
		</div>
	);
}

function ResponseChunks({
	attempt,
	chunks,
}: {
	// Unset when the call made a single attempt.
	attempt?: { number: number; of: number };
	chunks: GenerationRaw["attempts"][number]["responseChunks"];
}) {
	const label =
		attempt === undefined
			? "Response chunks"
			: `Response chunks of attempt ${attempt.number}`;
	const chunkLabel = (index: number) =>
		attempt === undefined
			? `Chunk ${index + 1}`
			: `Attempt ${attempt.number} chunk ${index + 1}`;
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-xs font-medium">
				{attempt === undefined
					? `Response chunks (${chunks.length})`
					: `Attempt ${attempt.number} of ${attempt.of}: response chunks (${chunks.length})`}
			</h3>
			{chunks.length === 0 ? (
				<Placeholder>No chunks recorded.</Placeholder>
			) : (
				<ol aria-label={label} className="flex flex-col gap-2">
					{chunks.map((chunk, index) => (
						// Chunks never change order.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						<li key={index} className="flex flex-col gap-1">
							<span className="text-xs text-muted-foreground">
								#{index + 1} · {chunk.t} ms
							</span>
							<JsonView label={chunkLabel(index)} value={chunk.data} />
						</li>
					))}
				</ol>
			)}
		</section>
	);
}
