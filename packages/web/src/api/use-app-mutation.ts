import { type UseMutationOptions, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { type ApiError, errorMessage } from "./client.ts";

// `useMutation`, telling of a failure in a toast, also once the component is
// gone: `failureTitle` gives the operation and what it was for, e.g. `Could not
// delete the conversation "Ferries"`, and the error follows on a line below.
// With null, or null from the function, the caller tells of failures itself.
//
// The title is made when the operation fails, by the function of the latest
// render: take what differs between operations, such as a name, from the
// variables only.
export function useAppMutation<
	TData = unknown,
	TVariables = void,
	TOnMutateResult = unknown,
>({
	failureTitle,
	onError,
	...options
}: UseMutationOptions<TData, ApiError, TVariables, TOnMutateResult> & {
	failureTitle: ((variables: TVariables) => string | null) | null;
}) {
	return useMutation({
		...options,
		onError: (error, variables, ...rest) => {
			const title = failureTitle?.(variables) ?? null;
			if (title !== null) {
				toast.error(title, { description: errorMessage(error) });
			}
			return onError?.(error, variables, ...rest);
		},
	});
}
