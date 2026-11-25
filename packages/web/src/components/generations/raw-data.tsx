import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import { prettyJson } from "../../lib/generation-details.ts";
import { generationRawQuery } from "../../lib/queries.ts";
import { Button } from "../ui/button.tsx";
import { JsonView, Status } from "./json-view.tsx";

export function RawData({ generationId }: { generationId: string }) {
	const raw = useQuery({ ...generationRawQuery(generationId), staleTime: 0 });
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
