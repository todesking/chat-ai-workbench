import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import type { GenerationRaw } from "../../lib/api-types.ts";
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

function CallSelect({
	call,
	calls,
	onChange,
}: {
	call: number;
	calls: number;
	onChange: (call: number) => void;
}) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs font-medium">
				LLM call
			</label>
			<Select
				value={String(call)}
				onValueChange={(value) => onChange(Number(value))}
			>
				<SelectTrigger id={id} size="sm" className="w-32">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{Array.from({ length: calls }, (_, index) => index).map((number) => (
						<SelectItem key={number} value={String(number)}>
							{`Call ${number + 1} of ${calls}`}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

// The raw data of one of the generation's `calls` LLM calls, which can be
// chosen when there is more than one. Nothing is fetched until there is one.
export function RawData({
	generationId,
	calls,
}: {
	generationId: string;
	calls: number;
}) {
	const [chosen, setCall] = useState(0);
	if (calls === 0) return <Status>No LLM calls recorded.</Status>;
	const call = chosen < calls ? chosen : 0;
	return (
		<div className="flex flex-col gap-4">
			{calls >= 2 && (
				<CallSelect call={call} calls={calls} onChange={setCall} />
			)}
			<CallRawData generationId={generationId} call={call} />
		</div>
	);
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
	if (raw.isPending) return <Status>Loading...</Status>;
	if (raw.isError) {
		return (
			<Status>{`Failed to load the raw data: ${errorMessage(raw.error)}`}</Status>
		);
	}
	const { requestBody, attempts } = raw.data;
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
				<Status>No chunks recorded.</Status>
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
