import { describe, expect, it } from "vitest";
import { toEventIterator } from "./event-iterator.ts";
import { GenerationEventBuffer } from "./generation/events.ts";
import type { GenerationEvent } from "./shared/generation-events.ts";

async function collect(
	iterator: AsyncIterable<GenerationEvent>,
): Promise<GenerationEvent[]> {
	const events: GenerationEvent[] = [];
	for await (const event of iterator) events.push(event);
	return events;
}

function started(buffer: GenerationEventBuffer): void {
	buffer.push({
		type: "started",
		generationId: "g",
		conversationId: "c",
		purpose: "reply",
		messageId: "m",
	});
}

describe("toEventIterator", () => {
	it("yields replayed and live events until the terminal event", async () => {
		const buffer = new GenerationEventBuffer();
		started(buffer);
		const iterator = toEventIterator<GenerationEvent>((observer) =>
			buffer.subscribe(observer),
		);
		const result = collect(iterator);
		buffer.push({ type: "delta", index: 0, text: "a" });
		await Promise.resolve();
		buffer.push({
			type: "error",
			error: { code: "x", message: "y" },
			content: [],
		});
		expect((await result).map((event) => event.type)).toEqual([
			"started",
			"delta",
			"error",
		]);
	});

	it("stops when the signal is aborted", async () => {
		const buffer = new GenerationEventBuffer();
		started(buffer);
		const controller = new AbortController();
		const iterator = toEventIterator<GenerationEvent>(
			(observer) => buffer.subscribe(observer),
			controller.signal,
		);
		expect((await iterator.next()).value?.seq).toBe(1);
		const pending = iterator.next();
		controller.abort();
		expect((await pending).done).toBe(true);
		buffer.push({ type: "delta", index: 0, text: "a" });
		expect((await iterator.next()).done).toBe(true);
	});

	it("unsubscribes on return", async () => {
		const buffer = new GenerationEventBuffer();
		let unsubscribed = false;
		const iterator = toEventIterator<GenerationEvent>((observer) => {
			const unsubscribe = buffer.subscribe(observer);
			return () => {
				unsubscribed = true;
				unsubscribe();
			};
		});
		await iterator.return?.();
		expect(unsubscribed).toBe(true);
		expect((await iterator.next()).done).toBe(true);
	});
});
