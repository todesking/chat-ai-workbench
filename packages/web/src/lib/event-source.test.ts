import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EventSourceOptions, openEventSource } from "./event-source.ts";

type Item = { n: number };

const schema: EventSourceOptions<Item>["schema"] = {
	safeParse: (value) =>
		typeof value === "object" &&
		value !== null &&
		"n" in value &&
		typeof value.n === "number"
			? { success: true, data: { n: value.n } }
			: { success: false },
};

class FakeEventSource extends EventTarget {
	static last: FakeEventSource | undefined;
	readonly url: string;
	readyState = 0;
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	close = vi.fn(() => {
		this.readyState = 2;
	});

	constructor(url: string) {
		super();
		this.url = url;
		FakeEventSource.last = this;
		// As in browsers, the handler properties get every event of their name.
		this.addEventListener("open", (event) => this.onopen?.(event));
		this.addEventListener("error", (event) => this.onerror?.(event));
	}

	open() {
		this.readyState = 1;
		this.dispatchEvent(new Event("open"));
	}

	emit(type: string, data: unknown) {
		this.dispatchEvent(new MessageEvent(type, { data }));
	}

	fail(readyState: number) {
		this.readyState = readyState;
		this.dispatchEvent(new Event("error"));
	}
}

function open() {
	const handlers = {
		onEvent: vi.fn<(event: Item) => void>(),
		onOpen: vi.fn(),
		onDrop: vi.fn(),
		onFail: vi.fn(),
	};
	const close = openEventSource("/events", {
		types: ["item", "error"],
		schema,
		...handlers,
	});
	const source = FakeEventSource.last;
	if (source === undefined) throw new Error("no EventSource");
	return { ...handlers, close, source };
}

describe("openEventSource", () => {
	beforeEach(() => {
		FakeEventSource.last = undefined;
		vi.stubGlobal("EventSource", FakeEventSource);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("delivers the events of the listed types", () => {
		const { source, onEvent } = open();
		expect(source.url).toBe("/events");
		source.emit("item", '{"n":1}');
		source.emit("other", '{"n":2}');
		expect(onEvent.mock.calls).toEqual([[{ n: 1 }]]);
	});

	it("drops malformed JSON and events that do not match the schema", () => {
		const { source, onEvent, onFail } = open();
		source.emit("item", "not json");
		source.emit("item", '{"n":"1"}');
		source.emit("item", { n: 1 });
		expect(onEvent).not.toHaveBeenCalled();
		expect(onFail).not.toHaveBeenCalled();
		expect(source.close).not.toHaveBeenCalled();
		source.emit("item", '{"n":2}');
		expect(onEvent.mock.calls).toEqual([[{ n: 2 }]]);
	});

	it("tells an SSE event named error from a connection error", () => {
		const { source, onEvent, onDrop, onFail } = open();
		source.open();
		source.emit("error", '{"n":1}');
		source.emit("error", "not json");
		expect(onEvent.mock.calls).toEqual([[{ n: 1 }]]);
		expect(onDrop).not.toHaveBeenCalled();

		source.fail(0);
		expect(onEvent).toHaveBeenCalledTimes(1);
		expect(onDrop).toHaveBeenCalledTimes(1);
		expect(onFail).not.toHaveBeenCalled();
	});

	it("reports each connection and drop, then closes when refused", () => {
		const { source, onOpen, onDrop, onFail } = open();
		source.open();
		source.fail(0);
		source.fail(0);
		source.open();
		expect(onOpen).toHaveBeenCalledTimes(2);
		expect(onDrop).toHaveBeenCalledTimes(2);

		source.fail(2);
		source.fail(2);
		expect(onFail).toHaveBeenCalledTimes(1);
		expect(onDrop).toHaveBeenCalledTimes(2);
		expect(source.close).toHaveBeenCalledTimes(1);
	});

	it("calls no handler after it is closed", () => {
		const { source, close, onEvent, onOpen, onDrop, onFail } = open();
		close();
		close();
		expect(source.close).toHaveBeenCalledTimes(1);
		source.open();
		source.emit("item", '{"n":1}');
		source.fail(0);
		source.fail(2);
		for (const handler of [onEvent, onOpen, onDrop, onFail]) {
			expect(handler).not.toHaveBeenCalled();
		}
	});
});
