import {
	type FetchNextPageOptions,
	type QueryKey,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useState } from "react";

type InfiniteList = {
	fetchNextPage: (
		options?: FetchNextPageOptions,
	) => Promise<{ hasNextPage: boolean }>;
	isFetchingNextPage: boolean;
};

// Loads the next page of an infinite query. A refetch of the loaded pages
// (as on the application's events) is waited for rather than cancelled, as
// TanStack Query does by default, which would drop its newer pages. Joins a
// next page that is already loading. `loading` includes the wait.
export function useLoadMore(queryKey: QueryKey, list: InfiniteList) {
	const queryClient = useQueryClient();
	const [waiting, setWaiting] = useState(0);
	const { fetchNextPage } = list;
	const loadMore = useCallback(async () => {
		setWaiting((n) => n + 1);
		try {
			for (;;) {
				const state = queryClient.getQueryState(queryKey);
				const refetching =
					state !== undefined &&
					state.fetchStatus !== "idle" &&
					state.fetchMeta?.fetchMore === undefined;
				// While refetching, this only waits for the refetch.
				const result = await fetchNextPage({ cancelRefetch: false });
				if (!refetching || !result.hasNextPage) return;
			}
		} finally {
			setWaiting((n) => n - 1);
		}
	}, [queryClient, queryKey, fetchNextPage]);
	return { loadMore, loading: list.isFetchingNextPage || waiting > 0 };
}
