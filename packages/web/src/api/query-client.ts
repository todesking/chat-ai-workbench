import { MutationCache, QueryClient } from "@tanstack/react-query";
import { ApiError, toApiError } from "./client.ts";
import { queryKeys } from "./queries.ts";

declare module "@tanstack/react-query" {
	interface Register {
		defaultError: ApiError;
	}
}

const MAX_RETRIES = 2;

// Changes are refused while config.json is invalid; refreshes the status
// so that the banner tells why.
export function refreshConfigStatusOn(
	queryClient: QueryClient,
	error: unknown,
) {
	if (toApiError(error).hasCode("config_invalid")) {
		void queryClient.invalidateQueries({ queryKey: queryKeys.configStatus });
	}
}

export function createQueryClient(): QueryClient {
	const queryClient: QueryClient = new QueryClient({
		mutationCache: new MutationCache({
			onError: (error) => refreshConfigStatusOn(queryClient, error),
		}),
		defaultOptions: {
			queries: {
				retry: (failureCount, error) =>
					!(error instanceof ApiError && error.isClientError) &&
					failureCount < MAX_RETRIES,
				refetchOnWindowFocus: false,
			},
		},
	});
	return queryClient;
}
