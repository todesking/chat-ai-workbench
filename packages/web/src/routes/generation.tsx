import { getRouteApi } from "@tanstack/react-router";
import { GenerationDetails } from "../components/generations/generation-details.tsx";
import { Page } from "../components/layout/page.tsx";

const route = getRouteApi("/generations/$generationId");

export function GenerationPage() {
	const { generationId } = route.useParams();
	return (
		<Page
			title="Generation"
			description={<span className="font-mono text-xs">{generationId}</span>}
		>
			<GenerationDetails key={generationId} generationId={generationId} />
		</Page>
	);
}
