import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LoadError } from "../components/common/load-error.tsx";
import { LoadMoreButton } from "../components/common/load-more-button.tsx";
import { Page, Placeholder } from "../components/common/page.tsx";
import { GenerationFilters } from "../components/generations/generation-filters.tsx";
import { GenerationTable } from "../components/generations/generation-table.tsx";
import type { GenerationSummary } from "../lib/api-types.ts";
import { UNTITLED } from "../lib/conversation-title.ts";
import {
	type GenerationListChange,
	updateGenerationListSearch,
	validateGenerationListSearch,
} from "../lib/generation-list.ts";
import { providerLabel } from "../lib/provider-names.ts";
import {
	conversationQuery,
	generationListQuery,
	providersQuery,
} from "../lib/queries.ts";
import { usePagedQuery } from "../lib/use-paged-query.ts";

const route = getRouteApi("/generations");

// The title for the conversation chip: from a listed row when there is one,
// otherwise fetched.
function useConversationTitle(
	conversationId: string | undefined,
	generations: GenerationSummary[] | undefined,
): string | undefined {
	const row =
		conversationId === undefined
			? undefined
			: generations?.find((g) => g.conversationId === conversationId);
	const fetched = useQuery({
		...conversationQuery(conversationId ?? ""),
		enabled:
			conversationId !== undefined &&
			generations !== undefined &&
			row === undefined,
		select: (conversation) => conversation.title,
	});
	if (conversationId === undefined) return undefined;
	if (row !== undefined) return row.conversationTitle ?? UNTITLED;
	if (fetched.isSuccess) return fetched.data ?? UNTITLED;
	return undefined;
}

export function GenerationsPage() {
	// The router keeps unvalidated keys from the URL alongside the validated
	// ones, so the search is validated again here.
	const search = route.useSearch({ select: validateGenerationListSearch });
	const navigate = route.useNavigate();
	const list = usePagedQuery(generationListQuery(search));
	const generations = list.items;
	const conversationTitle = useConversationTitle(
		search.conversationId,
		generations,
	);
	const providers = useQuery(providersQuery);
	const providerName = (id: string) => providerLabel(id, providers.data);
	const change = (update: GenerationListChange) =>
		void navigate({
			search: (previous) => updateGenerationListSearch(previous, update),
		});

	let body: ReactNode;
	if (list.isPending) body = <Placeholder>Loading...</Placeholder>;
	else if (generations === undefined) body = null;
	else if (generations.length === 0) {
		body = <Placeholder>No generations.</Placeholder>;
	} else {
		body = (
			<GenerationTable
				generations={generations}
				search={search}
				providerName={providerName}
				onFilter={change}
				onOpen={(generationId) =>
					void navigate({
						to: "/generations/$generationId",
						params: { generationId },
						state: { generationListSearch: search },
					})
				}
			/>
		);
	}

	return (
		<Page
			title="Generations"
			description="Model calls across conversations, newest first."
			wide
		>
			<GenerationFilters
				search={search}
				conversationTitle={conversationTitle}
				providerName={providerName}
				onChange={change}
			/>
			{body}
			<LoadError message="Could not load the generations" error={list.error} />
			<LoadMoreButton list={list} className="self-center" />
		</Page>
	);
}
