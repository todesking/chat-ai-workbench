import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { apiCall, client } from "./api.ts";
import type { SubmitKey } from "./api-types.ts";

const PAGE_SIZE = 50;

export const queryKeys = {
	conversations: ["conversations"] as const,
	conversationList: ["conversations", "list"] as const,
	conversation: (id: string) => ["conversations", "detail", id] as const,
	appSettings: ["config", "app"] as const,
};

export const conversationListQuery = infiniteQueryOptions({
	queryKey: queryKeys.conversationList,
	queryFn: ({ pageParam }) =>
		apiCall(
			client.api.conversations.$get({
				query: {
					limit: String(PAGE_SIZE),
					...(pageParam === "" ? {} : { cursor: pageParam }),
				},
			}),
		),
	// "" requests the first page.
	initialPageParam: "",
	getNextPageParam: (page) => page.nextCursor ?? undefined,
});

export function conversationQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.conversation(id),
		queryFn: () =>
			apiCall(client.api.conversations[":id"].$get({ param: { id } })),
	});
}

export const appSettingsQuery = queryOptions({
	queryKey: queryKeys.appSettings,
	queryFn: () => apiCall(client.api.config.app.$get()),
	staleTime: 60_000,
});

export const DEFAULT_SUBMIT_KEY: SubmitKey = "mod+enter";
