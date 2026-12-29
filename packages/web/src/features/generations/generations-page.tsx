import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import {
	type GenerationListChange,
	updateGenerationListSearch,
	validateGenerationListSearch,
} from "../../api/generation-list.ts";
import {
	conversationQuery,
	generationListQuery,
	providersQuery,
} from "../../api/queries.ts";
import type { GenerationSummary } from "../../api/types.ts";
import { Page } from "../../components/common/page.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { providerLabel } from "../../lib/provider-names.ts";
import { usePagedQuery } from "../../lib/use-paged-query.ts";
import { GenerationFilters } from "./generation-filters.tsx";
import { GenerationList } from "./generation-list.tsx";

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
	const conversationTitle = useConversationTitle(
		search.conversationId,
		list.items,
	);
	const providers = useQuery(providersQuery);
	const providerName = (id: string) => providerLabel(id, providers.data);
	const change = (update: GenerationListChange) =>
		void navigate({
			search: (previous) => updateGenerationListSearch(previous, update),
		});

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
			<GenerationList
				list={list}
				filters={{ search, onChange: change }}
				providerName={providerName}
				onOpen={(generationId) =>
					void navigate({
						to: "/generations/$generationId",
						params: { generationId },
						state: { generationListSearch: search },
					})
				}
			/>
		</Page>
	);
}
