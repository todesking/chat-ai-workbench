import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { errorMessage } from "../../api/client.ts";
import { refreshConfigStatusOn } from "../../api/query-client.ts";

// Runs `action` one at a time. Its state is kept in the component only, not in
// a mutation cache, since what is submitted may hold an API key.
export function useSubmit<TArgs extends unknown[]>(
	action: (...args: TArgs) => Promise<unknown>,
) {
	const queryClient = useQueryClient();
	const running = useRef(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = async (...args: TArgs) => {
		if (running.current) return;
		running.current = true;
		setPending(true);
		setError(null);
		try {
			await action(...args);
		} catch (caught) {
			refreshConfigStatusOn(queryClient, caught);
			setError(errorMessage(caught));
		} finally {
			running.current = false;
			setPending(false);
		}
	};

	return { submit, pending, error };
}
