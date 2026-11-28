import {
	type GenerationEvent,
	type GenerationEventData,
	isTerminalEvent,
} from "../shared/generation-events.ts";

export type GenerationEventObserver = {
	onEvent(event: GenerationEvent): void;
	// Called once no further events will be delivered.
	onEnd(): void;
};

export class GenerationEventBuffer {
	readonly #events: GenerationEvent[] = [];
	readonly #observers = new Set<GenerationEventObserver>();
	#closed = false;

	get closed(): boolean {
		return this.#closed;
	}

	get lastSeq(): number {
		return this.#events.length;
	}

	// The buffer closes itself after a terminal event.
	push(data: GenerationEventData): GenerationEvent {
		if (this.#closed) throw new Error("The event buffer is closed");
		const event: GenerationEvent = { ...data, seq: this.#events.length + 1 };
		this.#events.push(event);
		if (isTerminalEvent(data)) this.#closed = true;
		const observers = [...this.#observers];
		if (this.#closed) this.#observers.clear();
		// A failing subscriber must not break the generation or other
		// subscribers.
		for (const observer of observers) {
			try {
				observer.onEvent(event);
				if (this.#closed) observer.onEnd();
			} catch {
				this.#observers.delete(observer);
			}
		}
		return event;
	}

	// Replays the buffered events with seq greater than `after`, then
	// delivers new ones until the terminal event.
	subscribe(observer: GenerationEventObserver, after = 0): () => void {
		for (const event of this.#events) {
			if (event.seq > after) observer.onEvent(event);
		}
		if (this.#closed) {
			observer.onEnd();
			return () => {};
		}
		this.#observers.add(observer);
		return () => {
			this.#observers.delete(observer);
		};
	}
}

// Adapts an observer-style subscription to an async iterator. Returning
// from the iterator or aborting `signal` unsubscribes immediately.
export function toEventIterator(
	subscribe: (observer: GenerationEventObserver) => () => void,
	signal?: AbortSignal,
): AsyncIterableIterator<GenerationEvent> {
	const queue: GenerationEvent[] = [];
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
	const done = (): IteratorResult<GenerationEvent> => ({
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
