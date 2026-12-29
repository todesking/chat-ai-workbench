import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { errorMessage } from "../../api/client.ts";
import { refreshConfigStatusOn } from "../../api/query-client.ts";
import { errorToast } from "../../lib/error-toast.ts";
import { useMounted } from "../../lib/use-mounted.ts";

// Runs a dialog's `action` one at a time and closes the dialog once it
// resolves, unless with `false`: nothing was submitted. The state is kept in
// the component only, not in a mutation cache, since what is submitted may hold
// an API key.
//
// A failure is given as `error`, or told in a toast under `failureTitle` when
// the dialog has been closed meanwhile. The title names the operation and what
// it was for, e.g. `Could not rename the project "Atlas"`, and is taken as it
// was on submitting. With null, the caller tells of failures itself.
//
// `submit` resolves with whether it was submitted, for input that is emptied
// then.
export function useSubmit<TArgs extends unknown[]>(
	action: (...args: TArgs) => Promise<unknown>,
	{
		failureTitle,
		onClose,
	}: { failureTitle: string | null; onClose: () => void },
) {
	const queryClient = useQueryClient();
	const mounted = useMounted();
	const running = useRef(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = async (...args: TArgs) => {
		if (running.current) return false;
		running.current = true;
		setPending(true);
		setError(null);
		try {
			const submitted = (await action(...args)) !== false;
			// Once closed, it would close the one opened after it.
			if (submitted && mounted.current) onClose();
			return submitted;
		} catch (caught) {
			refreshConfigStatusOn(queryClient, caught);
			if (failureTitle === null) return false;
			const message = errorMessage(caught);
			if (mounted.current) setError(message);
			else errorToast(failureTitle, message);
			return false;
		} finally {
			running.current = false;
			setPending(false);
		}
	};

	return { submit, pending, error };
}
