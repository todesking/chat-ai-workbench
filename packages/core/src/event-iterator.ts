export type EventObserver<E> = {
	onEvent(event: E): void;
	// Called once no further events will be delivered.
	onEnd(): void;
};

// Adapts an observer-style subscription to an async iterator. Returning
// from the iterator or aborting `signal` unsubscribes immediately.
export function toEventIterator<E>(
	subscribe: (observer: EventObserver<E>) => () => void,
	signal?: AbortSignal,
): AsyncIterableIterator<E> {
	const queue: E[] = [];
	let ended = false;
	let stopped = false;
	let wake: (() => void) | undefined;
	const notify = () => {
		const resolve = wake;
		wake = undefined;
		resolve?.();
	};
	let unsubscribe: (() => void) | undefined;
	const stop = () => {
		if (stopped) return;
		stopped = true;
		queue.length = 0;
		unsubscribe?.();
		signal?.removeEventListener("abort", stop);
		notify();
	};
	if (signal?.aborted) {
		stopped = true;
	} else {
		signal?.addEventListener("abort", stop, { once: true });
		unsubscribe = subscribe({
			onEvent: (event) => {
				if (stopped) return;
				queue.push(event);
				notify();
			},
			onEnd: () => {
				ended = true;
				notify();
			},
		});
		if (stopped) unsubscribe();
	}
	const done = (): IteratorResult<E> => ({
		done: true,
		value: undefined,
	});
	return {
		async next() {
			while (true) {
				if (stopped) return done();
				const event = queue.shift();
				if (event !== undefined) return { done: false, value: event };
				if (ended) {
					stop();
					return done();
				}
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
			}
		},
		async return() {
			stop();
			return done();
		},
		[Symbol.asyncIterator]() {
			return this;
		},
	};
}
