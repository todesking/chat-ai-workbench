import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, toApiError } from "./api.ts";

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

export function createQueryClient(): QueryClient {
	return new QueryClient({
		mutationCache: new MutationCache({
			onError: (error, _variables, _onMutateResult, mutation) => {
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
}
