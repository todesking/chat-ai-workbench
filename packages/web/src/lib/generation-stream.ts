import {
	GENERATION_EVENT_TYPES,
	type GenerationEvent,
	GenerationEventSchema,
	isTerminalEvent,
} from "@caw/core/shared";

export type GenerationStreamEnd = "terminal" | "failed";

export type GenerationStreamHandlers = {
	onEvent: (event: GenerationEvent) => void;
	// No further events: a terminal event arrived, or the server refused the
	// connection.
	onEnd: (reason: GenerationStreamEnd) => void;
};

const EVENT_SOURCE_CLOSED = 2;

function parseEvent(data: unknown): GenerationEvent | undefined {
	if (typeof data !== "string") return undefined;
	try {
		const result = GenerationEventSchema.safeParse(JSON.parse(data));
		return result.success ? result.data : undefined;
	} catch {
		return undefined;
	}
}

// Subscribes to `GET /api/generations/:id/events`. EventSource reconnects on
// its own after a dropped connection and resumes with Last-Event-ID; the
// source is closed after a terminal event so it does not reconnect to the
// finished stream. Returns a function that unsubscribes.
export function subscribeGeneration(
	generationId: string,
	handlers: GenerationStreamHandlers,
): () => void {
	const source = new EventSource(
		`/api/generations/${encodeURIComponent(generationId)}/events`,
	);
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		source.close();
	};
	const onMessage = (message: Event) => {
		// The SSE "error" event shares its name with the connection error event,
		// which carries no data.
		if (closed || !(message instanceof MessageEvent)) return;
		const event = parseEvent(message.data);
		if (event === undefined) return;
		handlers.onEvent(event);
		if (isTerminalEvent(event)) {
			close();
			handlers.onEnd("terminal");
		}
	};
	for (const type of GENERATION_EVENT_TYPES) {
		source.addEventListener(type, onMessage);
	}
	source.onerror = () => {
		if (closed || source.readyState !== EVENT_SOURCE_CLOSED) return;
		close();
		handlers.onEnd("failed");
	};
	return close;
}
