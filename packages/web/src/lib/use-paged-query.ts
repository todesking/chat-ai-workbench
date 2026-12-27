import {
	type DefaultError,
	hashKey,
	type InfiniteData,
	type QueryKey,
	type UndefinedInitialDataInfiniteOptions,
	useInfiniteQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

// Runs a query of a list read page by page. `items` holds those of the loaded
// pages, or undefined before the first.
//
// `loadMore` loads the next page. A refetch of the loaded pages (as on the
// application's events) is waited for rather than cancelled, as TanStack Query
// does by default, which would drop its newer pages. Joins a next page that is
// already loading. Loads nothing if the query key is another one after the wait.
// `loadingMore` includes the wait, but not the loads of another query key.
export function usePagedQuery<
	TPage extends { items: unknown[] },
	TKey extends QueryKey,
>(
	options: UndefinedInitialDataInfiniteOptions<
		TPage,
		DefaultError,
		InfiniteData<TPage>,
		TKey,
		string
	>,
) {
	const { queryKey } = options;
	const queryClient = useQueryClient();
	const list = useInfiniteQuery(options);
	const keyHash = hashKey(queryKey);
	// The key hash of each running `loadMore`.
	const [waiting, setWaiting] = useState<string[]>([]);
	// The key `fetchNextPage` acts on: set after the effect of `useInfiniteQuery`
	// that changes it.
	const currentHash = useRef(keyHash);
	useEffect(() => {
		currentHash.current = keyHash;
	}, [keyHash]);
	const { fetchNextPage } = list;
	const loadMore = useCallback(async () => {
		setWaiting((hashes) => [...hashes, keyHash]);
		try {
			for (;;) {
				const state = queryClient.getQueryState(queryKey);
				const refetching =
					state !== undefined &&
					state.fetchStatus !== "idle" &&
					state.fetchMeta?.fetchMore === undefined;
				// While refetching, this only waits for the refetch.
				const result = await fetchNextPage({ cancelRefetch: false });
				if (!refetching || currentHash.current !== keyHash) return;
				if (!result.hasNextPage) return;
			}
		} finally {
			setWaiting((hashes) => hashes.toSpliced(hashes.indexOf(keyHash), 1));
		}
	}, [queryClient, queryKey, keyHash, fetchNextPage]);

	const items = list.data?.pages.flatMap<TPage["items"][number]>(
		(page) => page.items,
	);
	// Not `...list`: reading every property would render again whenever a
	// refetch starts or ends.
	return {
		data: list.data,
		error: list.error,
		isPending: list.isPending,
		isError: list.isError,
		isLoadingError: list.isLoadingError,
		isPlaceholderData: list.isPlaceholderData,
		hasNextPage: list.hasNextPage,
		items,
		loadMore,
		loadingMore: list.isFetchingNextPage || waiting.includes(keyHash),
	};
}
