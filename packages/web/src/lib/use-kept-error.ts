import { useState } from "react";

// Fetching a failed query without data again drops its error and makes it
// pending: the error to keep showing meanwhile, until `key` changes.
export function useKeptError<TError>(
	error: TError | null,
	key: string,
): TError | null {
	const [kept, setKept] = useState({ key, error });
	if (key !== kept.key || (error !== null && error !== kept.error)) {
		setKept({ key, error });
		return error;
	}
	return error ?? kept.error;
}
