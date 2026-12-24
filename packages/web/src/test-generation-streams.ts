import { type GenerationEventData, isTerminalEvent } from "@caw/shared";
import type { GenerationStreamHandlers } from "./api/generation-stream.ts";

// Stands in for `api/generation-stream.ts`, which needs an EventSource. A test
// file mocks the module itself, as `vi.mock` works only there:
//
//   vi.mock("../../api/generation-stream.ts", () =>
//     import("../../test-generation-streams.ts"),
//   );

const subscribed = new Map<string, GenerationStreamHandlers>();
let seq = 0;

export function subscribeGeneration(
	id: string,
	handlers: GenerationStreamHandlers,
): () => void {
	subscribed.set(id, handlers);
	return () => {
		// Not a later subscription to the same generation.
		if (subscribed.get(id) === handlers) subscribed.delete(id);
	};
}

export const streams = {
	has: (id: string) => subscribed.has(id),

	// Sends events to the generation's subscriber; a terminal one ends the stream.
	emit(id: string, ...events: GenerationEventData[]) {
		const handlers = subscribed.get(id);
		if (handlers === undefined) throw new Error(`not subscribed: ${id}`);
		for (const data of events) {
			seq += 1;
			const event = { ...data, seq };
			handlers.onEvent(event);
			if (isTerminalEvent(event)) handlers.onEnd("terminal");
		}
	},

	reset() {
		subscribed.clear();
	},
};
