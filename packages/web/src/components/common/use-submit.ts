import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { errorMessage } from "../../lib/api.ts";
import { refreshConfigStatusOn } from "../../lib/query.ts";

// Runs `action` one at a time. Its state is kept in the component only, not in
// a mutation cache, since what is submitted may hold an API key.
export function useSubmit(action: () => Promise<unknown>) {
	const queryClient = useQueryClient();
	const running = useRef(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = async () => {
		if (running.current) return;
		running.current = true;
		setPending(true);
		setError(null);
		try {
			await action();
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
