import type { AppEvent } from "@caw/shared";
import type { Query, QueryClient, QueryFilters } from "@tanstack/react-query";
import { queryKeys } from "./queries.ts";

// Something that changed on the server: what an event of the app tells, or a
// project deleted, restored or purged with its conversations, whose ids the
// client does not know.
export type Change =
	| AppEvent
	| { type: "project-with-conversations"; projectId: string };

export const CONVERSATION_LISTS: readonly QueryFilters[] = [
	{ queryKey: queryKeys.conversationList },
	{ queryKey: queryKeys.trash },
	{ queryKey: queryKeys.projectConversationLists },
];

export const CONFIG_QUERIES: readonly QueryFilters[] = [
	{ queryKey: queryKeys.configStatus },
	// Not the model lists and sign-in states below it.
	{ queryKey: queryKeys.providers, exact: true },
	{ queryKey: queryKeys.presets },
	{ queryKey: queryKeys.appSettings },
	{ queryKey: queryKeys.tools },
];

// The presets behind them may have changed, which no conversation tells.
const EFFECTIVE_SETTINGS: QueryFilters = {
	queryKey: queryKeys.conversationDetails,
	predicate: ({ queryKey }) => queryKey[3] === "effective-settings",
};

// The projects without their documents, which are under them.
const PROJECT_DETAILS: QueryFilters = {
	queryKey: queryKeys.projectDetails,
	predicate: ({ queryKey }) => queryKey.length === 3,
};

// The queries whose data a change affects.
export function changedQueries(change: Change): QueryFilters[] {
	switch (change.type) {
		case "conversation":
			return [
				...CONVERSATION_LISTS,
				{ queryKey: queryKeys.searches },
				// Projects are ordered by their conversations' activity. Also the
				// projects in the trash (under the list's key), which show their
				// conversation counts.
				{ queryKey: queryKeys.projectList },
				// Their conversation counts and last activity. All of them, as the
				// event does not tell the projects, two of them for a move.
				PROJECT_DETAILS,
				...(change.detail
					? [{ queryKey: queryKeys.conversation(change.id) }]
					: []),
			];
		case "generation":
			return [
				{ queryKey: queryKeys.generationLists },
				{ queryKey: queryKeys.generation(change.id) },
			];
		case "project":
			return [
				{ queryKey: queryKeys.projectList },
				{ queryKey: queryKeys.project(change.projectId) },
				EFFECTIVE_SETTINGS,
			];
		case "project-with-conversations":
			return [
				{ queryKey: queryKeys.projects },
				{ queryKey: queryKeys.conversations },
				{ queryKey: queryKeys.searches },
			];
		case "config":
			return [...CONFIG_QUERIES, EFFECTIVE_SETTINGS];
		case "chatgpt":
			return [{ queryKey: queryKeys.chatgptStatus(change.provider) }];
	}
}

// A running fetch is restarted, except for a first load (TanStack Query does
// not restart those) and the load of an infinite query's next page (which
// would be lost): they are followed by another fetch, as their response may be
// older than the change.
async function refetchQuery(
	queryClient: QueryClient,
	{ queryKey, state }: Query,
) {
	const exact = { queryKey, exact: true };
	const loading =
		state.fetchStatus !== "idle" &&
		(state.data === undefined || state.fetchMeta?.fetchMore !== undefined);
	if (loading) {
		await queryClient.refetchQueries(exact, { cancelRefetch: false });
	}
	await queryClient.invalidateQueries(exact);
}

// Marks the queries that match any of the filters as stale, and fetches those
// in use again, each once. Resolves when all have been fetched or have failed.
export async function refetchMatching(
	queryClient: QueryClient,
	filters: readonly QueryFilters[],
): Promise<void> {
	const cache = queryClient.getQueryCache();
	const queries = new Set(filters.flatMap((filter) => cache.findAll(filter)));
	await Promise.all(
		[...queries].map((query) => refetchQuery(queryClient, query)),
	);
}

export function invalidateChanged(
	queryClient: QueryClient,
	...changes: readonly Change[]
): Promise<void> {
	return refetchMatching(
		queryClient,
		changes.flatMap((change) => changedQueries(change)),
	);
}
