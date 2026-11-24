import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api.ts";

declare module "@tanstack/react-query" {
	interface Register {
		defaultError: ApiError;
	}
}

const MAX_RETRIES = 2;

export function createQueryClient(): QueryClient {
	return new QueryClient({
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
