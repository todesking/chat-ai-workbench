import type { ToolContext } from "./types.ts";

export class TimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`No complete response within ${timeoutMs / 1000} seconds`);
	}
}

// Runs `run` with a signal aborted by the call's signal or after `timeoutMs`,
// throwing a TimeoutError for the latter and the call's reason for the former,
// which wins when both are aborted.
export async function withTimeout<T>(
	ctx: ToolContext,
	timeoutMs: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const timeout = new AbortController();
	const timer = setTimeout(() => {
		timeout.abort(new TimeoutError(timeoutMs));
	}, timeoutMs);
	const signal = AbortSignal.any([ctx.signal, timeout.signal]);
	try {
		return await run(signal);
	} catch (error) {
		if (ctx.signal.aborted) throw ctx.signal.reason;
		if (timeout.signal.aborted) throw timeout.signal.reason;
		throw error;
	} finally {
		clearTimeout(timer);
	}
}
