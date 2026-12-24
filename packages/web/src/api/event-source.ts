export type EventSourceOptions<T> = {
	// The names of the SSE events to listen to.
	types: readonly string[];
	schema: {
		safeParse: (
			value: unknown,
		) => { success: true; data: T } | { success: false };
	};
	onEvent: (event: T) => void;
	// Connected, also after a dropped connection.
	onOpen?: () => void;
	// Disconnected, or failed to reconnect, and trying again. Called on every
	// failed attempt.
	onDrop?: () => void;
	// The server refused the connection; no further calls.
	onFail: () => void;
};

// `EventSource.CLOSED`, which the tests' fakes do not have.
const EVENT_SOURCE_CLOSED = 2;

function parseEvent<T>(
	data: unknown,
	schema: EventSourceOptions<T>["schema"],
): T | undefined {
	if (typeof data !== "string") return undefined;
	try {
		const result = schema.safeParse(JSON.parse(data));
		return result.success ? result.data : undefined;
	} catch {
		return undefined;
	}
}

// Opens an EventSource, which reconnects on its own after a dropped
// connection, and delivers the events that match the schema. Returns a
// function that closes it, after which no handler is called.
export function openEventSource<T>(
	url: string,
	{ types, schema, onEvent, onOpen, onDrop, onFail }: EventSourceOptions<T>,
): () => void {
	const source = new EventSource(url);
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		source.close();
	};
	source.onopen = () => {
		if (!closed) onOpen?.();
	};
	// An SSE event named "error" shares its name with the connection error
	// event, and only the former is a MessageEvent.
	const onMessage = (message: Event) => {
		if (closed || !(message instanceof MessageEvent)) return;
		const event = parseEvent(message.data, schema);
		if (event !== undefined) onEvent(event);
	};
	for (const type of types) source.addEventListener(type, onMessage);
	source.onerror = (error) => {
		if (closed || error instanceof MessageEvent) return;
		if (source.readyState !== EVENT_SOURCE_CLOSED) {
			onDrop?.();
			return;
		}
		close();
		onFail();
	};
	return close;
}
