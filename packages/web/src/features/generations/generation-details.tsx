import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useState } from "react";
import { ApiError, errorMessage } from "../../api/client.ts";
import { generationQuery } from "../../api/queries.ts";
import { RefetchNotice } from "../../components/common/load-error.tsx";
import { Placeholder } from "../../components/common/page.tsx";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "../../components/ui/tabs.tsx";
import { refetchIntervalFor } from "./generation-details.ts";
import { GenerationOverview } from "./generation-overview.tsx";
import { GenerationSteps, type StepView } from "./generation-steps.tsx";
import { type DiffBase, SettingsDiff } from "./settings-diff.tsx";

// Overview, settings diff and steps of a generation. A running generation's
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
	const [tab, setTab] = useState("overview");
	const [diffBase, setDiffBase] = useState<DiffBase>();
	// The step shown in Steps; null follows the last one.
	const [chosenStep, setChosenStep] = useState<number | null>(null);
	const [stepView, setStepView] = useState<StepView>("step");
	if (generation.isPending) {
		return (
			<div className={className}>
				<Placeholder>Loading...</Placeholder>
			</div>
		);
	}
	if (generation.data === undefined) {
		const notFound =
			generation.error instanceof ApiError && generation.error.status === 404;
		return (
			<div className={className}>
				<Placeholder>
					{notFound
						? "This generation does not exist."
						: `Failed to load the generation: ${errorMessage(generation.error)}`}
				</Placeholder>
			</div>
		);
	}
	return (
		<Tabs
			value={tab}
			onValueChange={setTab}
			className={cn("min-h-0", className)}
		>
			<RefetchNotice name="generation" error={generation.error} />
			<TabsList>
				<TabsTrigger value="overview">Overview</TabsTrigger>
				<TabsTrigger value="diff">Diff</TabsTrigger>
				<TabsTrigger value="steps">Steps</TabsTrigger>
			</TabsList>
			<TabsContent value="overview" className="min-h-0 overflow-y-auto">
				<GenerationOverview
					generation={generation.data}
					onViewPresetDiff={() => {
						setDiffBase("preset");
						setTab("diff");
					}}
					onOpenStep={(number) => {
						setChosenStep(number);
						setStepView("step");
						setTab("steps");
					}}
				/>
			</TabsContent>
			{/* Mounted, and so fetched, only when the tab is opened. */}
			<TabsContent value="diff" className="min-h-0 overflow-y-auto">
				<SettingsDiff
					generation={generation.data}
					base={diffBase}
					onBaseChange={setDiffBase}
				/>
			</TabsContent>
			<TabsContent value="steps" className="min-h-0 overflow-y-auto">
				<GenerationSteps
					generation={generation.data}
					chosenStep={chosenStep}
					onChooseStep={setChosenStep}
					view={stepView}
					onViewChange={setStepView}
				/>
			</TabsContent>
		</Tabs>
	);
}
