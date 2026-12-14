import { errorMessage } from "./error-message.ts";
import type { EventObserver } from "./event-iterator.ts";
import { consoleLogger, type Logger } from "./logger.ts";
import type { AppEvent } from "./shared/app-events.ts";

export type AppEventObserver = EventObserver<AppEvent>;

export type AppEventPublisher = Pick<AppEventBus, "publish">;

// Delivers events to the current subscribers and keeps none. Publish only
// after the change has been written, as subscribers read it right away.
export class AppEventBus {
	readonly #logger: Logger;
	readonly #observers = new Set<AppEventObserver>();
	#closed = false;

	constructor(options: { logger?: Logger } = {}) {
		this.#logger = options.logger ?? consoleLogger;
	}

	get subscriberCount(): number {
		return this.#observers.size;
	}

	// Never throws: a failing subscriber affects neither the others nor the
	// publisher.
	publish(event: AppEvent): void {
		for (const observer of [...this.#observers]) {
			this.#notify(() => observer.onEvent(event));
		}
	}

	// A subscription to a closed bus ends at once.
	subscribe(observer: AppEventObserver): () => void {
		if (this.#closed) {
			observer.onEnd();
			return () => {};
		}
		this.#observers.add(observer);
		return () => {
			this.#observers.delete(observer);
		};
	}

	// Ends every subscription.
	close(): void {
		this.#closed = true;
		const observers = [...this.#observers];
		this.#observers.clear();
		for (const observer of observers) this.#notify(() => observer.onEnd());
	}

	#notify(deliver: () => void): void {
		try {
			deliver();
		} catch (error) {
			this.#logger.warn(`App event subscriber failed: ${errorMessage(error)}`);
		}
	}
}
