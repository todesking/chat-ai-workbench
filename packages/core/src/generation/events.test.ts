import { describe, expect, it } from "vitest";
import type { GenerationEvent } from "../shared/generation-events.ts";
import { GenerationEventBuffer, toEventIterator } from "./events.ts";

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

describe("GenerationEventBuffer", () => {
	it("numbers events from 1 and closes after a terminal event", () => {
		const buffer = new GenerationEventBuffer();
		started(buffer);
		expect(buffer.push({ type: "delta", index: 0, text: "a" }).seq).toBe(2);
		expect(buffer.closed).toBe(false);
		buffer.push({ type: "aborted", content: [] });
		expect(buffer.closed).toBe(true);
		expect(buffer.lastSeq).toBe(3);
		expect(() => buffer.push({ type: "delta", index: 0, text: "b" })).toThrow();
	});

	it("replays events after the given seq and then delivers live events", () => {
		const buffer = new GenerationEventBuffer();
		started(buffer);
		buffer.push({ type: "part-start", index: 0, partType: "text" });
		buffer.push({ type: "delta", index: 0, text: "a" });
		const seen: number[] = [];
		let ended = false;
		buffer.subscribe(
			{
				onEvent: (event) => seen.push(event.seq),
				onEnd: () => {
					ended = true;
				},
			},
			1,
		);
		expect(seen).toEqual([2, 3]);
		buffer.push({ type: "delta", index: 0, text: "b" });
		buffer.push({
			type: "finished",
			finishReason: "stop",
			usage: null,
			content: [],
		});
		expect(seen).toEqual([2, 3, 4, 5]);
		expect(ended).toBe(true);
	});

	it("ends a subscription to a closed buffer right after the replay", () => {
		const buffer = new GenerationEventBuffer();
		started(buffer);
		buffer.push({ type: "aborted", content: [] });
		const seen: number[] = [];
		let ended = false;
		buffer.subscribe(
			{
				onEvent: (event) => seen.push(event.seq),
				onEnd: () => {
					ended = true;
				},
			},
			2,
		);
		expect(seen).toEqual([]);
		expect(ended).toBe(true);
	});

	it("stops delivering after unsubscribing", () => {
		const buffer = new GenerationEventBuffer();
		const seen: number[] = [];
		const unsubscribe = buffer.subscribe({
			onEvent: (event) => seen.push(event.seq),
			onEnd: () => {},
		});
		started(buffer);
		unsubscribe();
		buffer.push({ type: "delta", index: 0, text: "a" });
		expect(seen).toEqual([1]);
	});

	it("drops a subscriber that throws without affecting others", () => {
		const buffer = new GenerationEventBuffer();
		const seen: number[] = [];
		buffer.subscribe({
			onEvent: () => {
				throw new Error("broken");
			},
			onEnd: () => {},
		});
		buffer.subscribe({
			onEvent: (event) => seen.push(event.seq),
			onEnd: () => {},
		});
		started(buffer);
		buffer.push({ type: "delta", index: 0, text: "a" });
		expect(seen).toEqual([1, 2]);
	});
});

describe("toEventIterator", () => {
	it("yields replayed and live events until the terminal event", async () => {
		const buffer = new GenerationEventBuffer();
		started(buffer);
		const iterator = toEventIterator((observer) => buffer.subscribe(observer));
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
		const iterator = toEventIterator(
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
		const iterator = toEventIterator((observer) => {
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
