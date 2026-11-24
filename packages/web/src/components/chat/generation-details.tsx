import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import { generationQuery, generationRawQuery } from "../../lib/queries.ts";
import { Button } from "../ui/button.tsx";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "../ui/sheet.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx";

function JsonView({ value, label }: { value: unknown; label: string }) {
	return (
		<section aria-label={label}>
			<pre className="overflow-x-auto rounded-md bg-code-background p-3 font-mono text-xs whitespace-pre-wrap">
				{typeof value === "string" ? value : JSON.stringify(value, null, 2)}
			</pre>
		</section>
	);
}

// Pretty-prints text that holds JSON.
function prettyJson(text: string): string {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
}

function Status({ children }: { children: string }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}

function Snapshot({ generationId }: { generationId: string }) {
	const generation = useQuery(generationQuery(generationId));
	if (generation.isPending) return <Status>Loading...</Status>;
	if (generation.isError) {
		return (
			<Status>{`Failed to load the generation: ${errorMessage(generation.error)}`}</Status>
		);
	}
	const g = generation.data;
	return (
		<JsonView
			label="Snapshot"
			value={{
				provider: g.provider,
				model: g.model,
				status: g.status,
				settings: g.settings,
				providerSnapshot: g.providerSnapshot,
				inputMessageIds: g.inputMessageIds,
				attempts: g.attempts,
				usage: g.usage,
				finishReason: g.finishReason,
				error: g.error,
			}}
		/>
	);
}

function RawData({ generationId }: { generationId: string }) {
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

// Read-only views of a generation's snapshot and raw request and response.
// Render it only while it should be shown.
export function GenerationDetailsSheet({
	generationId,
	onOpenChange,
}: {
	generationId: string;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Sheet open onOpenChange={onOpenChange}>
			<SheetContent className="w-full sm:max-w-2xl">
				<SheetHeader className="pb-0">
					<SheetTitle>Generation details</SheetTitle>
					<SheetDescription className="font-mono text-xs">
						{generationId}
					</SheetDescription>
				</SheetHeader>
				<Tabs defaultValue="snapshot" className="min-h-0 flex-1 px-4 pb-4">
					<TabsList>
						<TabsTrigger value="snapshot">Snapshot</TabsTrigger>
						<TabsTrigger value="raw">Raw data</TabsTrigger>
					</TabsList>
					<TabsContent value="snapshot" className="min-h-0 overflow-y-auto">
						<Snapshot generationId={generationId} />
					</TabsContent>
					{/* Mounted, and so fetched, only when the tab is opened. */}
					<TabsContent value="raw" className="min-h-0 overflow-y-auto">
						<RawData generationId={generationId} />
					</TabsContent>
				</Tabs>
			</SheetContent>
		</Sheet>
	);
}
