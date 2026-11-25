import {
	getRouteApi,
	Link,
	useCanGoBack,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { GenerationDetails } from "../components/generations/generation-details.tsx";
import { Page } from "../components/layout/page.tsx";
import { Button } from "../components/ui/button.tsx";

const route = getRouteApi("/generations/$generationId");

// Opened from the list, it goes back in history so that the list keeps its
// filters and loaded pages; otherwise it opens the unfiltered list.
function BackToList() {
	const router = useRouter();
	const canGoBack = useCanGoBack();
	const listSearch = useLocation({
		select: (location) => location.state.generationListSearch,
	});
	return (
		<Button asChild variant="outline" size="sm">
			<Link
				to="/generations"
				search={listSearch ?? {}}
				onClick={(event) => {
					if (listSearch === undefined || !canGoBack) return;
					event.preventDefault();
					router.history.back();
				}}
			>
				<ArrowLeft />
				Generations
			</Link>
		</Button>
	);
}

export function GenerationPage() {
	const { generationId } = route.useParams();
	return (
		<Page
			title="Generation"
			description={<span className="font-mono text-xs">{generationId}</span>}
			actions={<BackToList />}
		>
			<GenerationDetails key={generationId} generationId={generationId} />
		</Page>
	);
}
