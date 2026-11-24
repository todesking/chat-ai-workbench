import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, toApiError } from "./api.ts";
import { queryKeys } from "./queries.ts";

declare module "@tanstack/react-query" {
	interface Register {
		defaultError: ApiError;
		mutationMeta: {
			// Set when the caller shows the error itself.
			suppressErrorToast?: boolean;
		};
	}
}

const MAX_RETRIES = 2;

// Changes are refused while config.json is invalid; refreshes the status
// so that the banner tells why without waiting for the next poll.
export function refreshConfigStatusOn(
	queryClient: QueryClient,
	error: unknown,
) {
	if (toApiError(error).code === "config_invalid") {
		void queryClient.invalidateQueries({ queryKey: queryKeys.configStatus });
	}
}

export function createQueryClient(): QueryClient {
	const queryClient: QueryClient = new QueryClient({
		mutationCache: new MutationCache({
			onError: (error, _variables, _onMutateResult, mutation) => {
				refreshConfigStatusOn(queryClient, error);
				if (mutation.meta?.suppressErrorToast) return;
				toast.error(toApiError(error).message);
			},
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
