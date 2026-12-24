import {
	GENERATION_EVENT_TYPES,
	type GenerationEvent,
	GenerationEventSchema,
	isTerminalEvent,
} from "@caw/shared";
import { openEventSource } from "./event-source.ts";

export type GenerationStreamEnd = "terminal" | "failed";

export type GenerationStreamHandlers = {
	onEvent: (event: GenerationEvent) => void;
	// No further events: a terminal event arrived, or the server refused the
	// connection.
	onEnd: (reason: GenerationStreamEnd) => void;
};

// Subscribes to `GET /api/generations/:id/events`. A dropped connection
// resumes with Last-Event-ID; the source is closed after a terminal event so
// it does not reconnect to the finished stream. Returns a function that
// unsubscribes.
export function subscribeGeneration(
	generationId: string,
	handlers: GenerationStreamHandlers,
): () => void {
	const close = openEventSource(
		`/api/generations/${encodeURIComponent(generationId)}/events`,
		{
			types: GENERATION_EVENT_TYPES,
			schema: GenerationEventSchema,
			onEvent: (event) => {
				handlers.onEvent(event);
				if (isTerminalEvent(event)) {
					close();
					handlers.onEnd("terminal");
				}
			},
			onFail: () => handlers.onEnd("failed"),
		},
	);
	return close;
}
