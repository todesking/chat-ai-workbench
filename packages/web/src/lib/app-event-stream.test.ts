import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeAppEvents } from "./app-event-stream.ts";

vi.unmock("./app-event-stream.ts");

class FakeEventSource extends EventTarget {
	static instances: FakeEventSource[] = [];
	readonly url: string;
	readyState = 0;
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(url: string) {
		super();
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	close() {
		this.readyState = 2;
	}

	open() {
		this.readyState = 1;
		this.onopen?.();
	}

	emit(type: string, data: string) {
		this.dispatchEvent(new MessageEvent(type, { data }));
	}

	fail(readyState: number) {
		this.readyState = readyState;
		this.onerror?.();
	}
}

function subscribe() {
	const handlers = { onOpen: vi.fn(), onEvent: vi.fn(), onFail: vi.fn() };
	const unsubscribe = subscribeAppEvents(handlers);
	const source = FakeEventSource.instances.at(-1);
	if (source === undefined) throw new Error("no EventSource");
	return { ...handlers, unsubscribe, source };
}

describe("subscribeAppEvents", () => {
	beforeEach(() => {
		FakeEventSource.instances = [];
		vi.stubGlobal("EventSource", FakeEventSource);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("delivers every type of event", () => {
		const { source, onEvent } = subscribe();
		expect(source.url).toBe("/api/events");
		const events = [
			{ type: "conversation", id: "c1", detail: true },
			{ type: "generation", id: "g1", conversationId: "c1" },
			{ type: "config" },
			{ type: "chatgpt", provider: "p" },
		];
		for (const event of events) source.emit(event.type, JSON.stringify(event));
		expect(onEvent.mock.calls.map(([event]) => event)).toEqual(events);
	});

	it("drops events that do not match the schema", () => {
		const { source, onEvent, onFail } = subscribe();
		source.emit("conversation", "not json");
		source.emit("conversation", JSON.stringify({ type: "conversation" }));
		source.emit("config", JSON.stringify({ type: "unknown" }));
		source.emit("unknown", JSON.stringify({ type: "config" }));
		expect(onEvent).not.toHaveBeenCalled();
		expect(onFail).not.toHaveBeenCalled();

		source.emit("config", JSON.stringify({ type: "config" }));
		expect(onEvent).toHaveBeenCalledTimes(1);
	});

	it("reports each connection, and a refused one as failed", () => {
		const { source, onOpen, onFail } = subscribe();
		source.open();
		// Dropped: EventSource reconnects on its own.
		source.fail(0);
		expect(onFail).not.toHaveBeenCalled();
		source.open();
		expect(onOpen).toHaveBeenCalledTimes(2);

		source.fail(2);
		expect(onFail).toHaveBeenCalledTimes(1);
	});

	it("stops after unsubscribing", () => {
		const { source, onOpen, onEvent, onFail, unsubscribe } = subscribe();
		unsubscribe();
		expect(source.readyState).toBe(2);
		source.open();
		source.emit("config", JSON.stringify({ type: "config" }));
		source.fail(2);
		expect(onOpen).not.toHaveBeenCalled();
		expect(onEvent).not.toHaveBeenCalled();
		expect(onFail).not.toHaveBeenCalled();
	});
});
