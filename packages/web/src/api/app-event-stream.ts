import { APP_EVENT_TYPES, type AppEvent, AppEventSchema } from "@caw/shared";
import { openEventSource } from "./event-source.ts";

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

// Subscribes to `GET /api/events`. Returns a function that unsubscribes.
export function subscribeAppEvents(
	handlers: AppEventStreamHandlers,
): () => void {
	return openEventSource("/api/events", {
		types: APP_EVENT_TYPES,
		schema: AppEventSchema,
		onOpen: () => handlers.onOpen(),
		onEvent: (event) => handlers.onEvent(event),
		onDrop: () => handlers.onDrop(),
		onFail: () => handlers.onFail(),
	});
}
