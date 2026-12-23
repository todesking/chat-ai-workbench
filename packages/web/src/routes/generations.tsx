import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { UNTITLED } from "../components/conversations/conversation-list.tsx";
import { GenerationFilters } from "../components/generations/generation-filters.tsx";
import { GenerationTable } from "../components/generations/generation-table.tsx";
import { LoadError } from "../components/layout/load-error.tsx";
import { Page, Placeholder } from "../components/layout/page.tsx";
import { Button } from "../components/ui/button.tsx";
import type { GenerationSummary } from "../lib/api-types.ts";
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
import { useLoadMore } from "../lib/use-load-more.ts";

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
	const listQuery = generationListQuery(search);
	const list = useInfiniteQuery(listQuery);
	const more = useLoadMore(listQuery.queryKey, list);
	const generations = list.data?.pages.flatMap((page) => page.items);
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
			{list.hasNextPage && (
				<Button
					type="button"
					variant="outline"
					className="self-center"
					disabled={more.loading}
					onClick={() => void more.loadMore()}
				>
					{more.loading ? "Loading..." : "Load more"}
				</Button>
			)}
		</Page>
	);
}
