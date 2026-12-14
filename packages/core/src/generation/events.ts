import type { EventObserver } from "../event-iterator.ts";
import {
	type GenerationEvent,
	type GenerationEventData,
	isTerminalEvent,
} from "../shared/generation-events.ts";

export type GenerationEventObserver = EventObserver<GenerationEvent>;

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
