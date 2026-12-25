function causeMessage(error: Error): string | undefined {
	return error.cause instanceof Error ? error.cause.message : undefined;
}

// The message of a failed request, with that of its cause: fetch only says
// "fetch failed" itself.
export function networkErrorMessage(error: unknown): string {
	return error instanceof Error
		? [error.message, causeMessage(error)]
				.filter((m) => m !== undefined)
				.join(": ")
		: String(error);
}
