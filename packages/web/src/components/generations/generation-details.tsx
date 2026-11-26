import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ApiError, errorMessage } from "../../lib/api.ts";
import { refetchIntervalFor } from "../../lib/generation-details.ts";
import { generationQuery } from "../../lib/queries.ts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx";
import { GenerationInput } from "./generation-input.tsx";
import { GenerationOutput } from "./generation-output.tsx";
import { GenerationOverview } from "./generation-overview.tsx";
import { Status } from "./json-view.tsx";
import { RawData } from "./raw-data.tsx";

// Overview, input, output and raw data of a generation. A running generation's
// snapshot is fetched again until it finishes.
export function GenerationDetails({
	generationId,
	className,
}: {
	generationId: string;
	className?: string;
}) {
	const generation = useQuery({
		...generationQuery(generationId),
		refetchInterval: (query) => refetchIntervalFor(query.state.data),
	});
	if (generation.isPending) {
		return (
			<div className={className}>
				<Status>Loading...</Status>
			</div>
		);
	}
	if (generation.isError) {
		const notFound =
			generation.error instanceof ApiError && generation.error.status === 404;
		return (
			<div className={className}>
				<Status>
					{notFound
						? "This generation does not exist."
						: `Failed to load the generation: ${errorMessage(generation.error)}`}
				</Status>
			</div>
		);
	}
	return (
		<Tabs defaultValue="overview" className={cn("min-h-0", className)}>
			<TabsList>
				<TabsTrigger value="overview">Overview</TabsTrigger>
				<TabsTrigger value="input">Input</TabsTrigger>
				<TabsTrigger value="output">Output</TabsTrigger>
				<TabsTrigger value="raw">Raw data</TabsTrigger>
			</TabsList>
			<TabsContent value="overview" className="min-h-0 overflow-y-auto">
				<GenerationOverview generation={generation.data} />
			</TabsContent>
			{/* Mounted, and so fetched, only when the tab is opened. */}
			<TabsContent value="input" className="min-h-0 overflow-y-auto">
				<GenerationInput
					generationId={generationId}
					purpose={generation.data.purpose}
				/>
			</TabsContent>
			<TabsContent value="output" className="min-h-0 overflow-y-auto">
				<GenerationOutput generation={generation.data} />
			</TabsContent>
			<TabsContent value="raw" className="min-h-0 overflow-y-auto">
				<RawData
					generationId={generationId}
					stepCount={generation.data.steps?.length ?? 0}
				/>
			</TabsContent>
		</Tabs>
	);
}
