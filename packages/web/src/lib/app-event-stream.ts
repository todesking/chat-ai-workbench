import {
	APP_EVENT_TYPES,
	type AppEvent,
	AppEventSchema,
} from "@caw/core/shared";

export type AppEventStreamHandlers = {
	// Connected, also after a dropped connection. Changes made while
	// disconnected are not reported.
	onOpen: () => void;
	onEvent: (event: AppEvent) => void;
	// Disconnected, or failed to reconnect, and trying again. Called on every
	// failed attempt.
	onDrop: () => void;
	// The server refused the connection; no further calls.
	onFail: () => void;
};

const EVENT_SOURCE_CLOSED = 2;

function parseEvent(data: unknown): AppEvent | undefined {
	if (typeof data !== "string") return undefined;
	try {
		const result = AppEventSchema.safeParse(JSON.parse(data));
		return result.success ? result.data : undefined;
	} catch {
		return undefined;
	}
}

// Subscribes to `GET /api/events`. EventSource reconnects on its own after a
// dropped connection. Returns a function that unsubscribes.
export function subscribeAppEvents(
	handlers: AppEventStreamHandlers,
): () => void {
	const source = new EventSource("/api/events");
	let closed = false;
	const close = () => {
		closed = true;
		source.close();
	};
	source.onopen = () => {
		if (!closed) handlers.onOpen();
	};
	const onMessage = (message: Event) => {
		if (closed || !(message instanceof MessageEvent)) return;
		const event = parseEvent(message.data);
		if (event !== undefined) handlers.onEvent(event);
	};
	for (const type of APP_EVENT_TYPES) source.addEventListener(type, onMessage);
	source.onerror = () => {
		if (closed) return;
		if (source.readyState !== EVENT_SOURCE_CLOSED) {
			handlers.onDrop();
			return;
		}
		close();
		handlers.onFail();
	};
	return close;
}
