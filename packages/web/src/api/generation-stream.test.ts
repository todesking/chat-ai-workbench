import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeGeneration } from "./generation-stream.ts";

class FakeEventSource extends EventTarget {
	static instances: FakeEventSource[] = [];
	readonly url: string;
	readyState = 0;
	onerror: ((event: Event) => void) | null = null;

	constructor(url: string) {
		super();
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	close() {
		this.readyState = 2;
	}

	emit(type: string, data: unknown, id: number) {
		this.dispatchEvent(
			new MessageEvent(type, {
				data: JSON.stringify(data),
				lastEventId: String(id),
			}),
		);
	}

	fail(readyState: number) {
		this.readyState = readyState;
		const event = new Event("error");
		this.dispatchEvent(event);
		this.onerror?.(event);
	}
}

function latest(): FakeEventSource {
	const source = FakeEventSource.instances.at(-1);
	if (source === undefined) throw new Error("no EventSource");
	return source;
}

describe("subscribeGeneration", () => {
	beforeEach(() => {
		FakeEventSource.instances = [];
		vi.stubGlobal("EventSource", FakeEventSource);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("delivers events and closes the source after a terminal event", () => {
		const onEvent = vi.fn();
		const onEnd = vi.fn();
		subscribeGeneration("g/1", { onEvent, onEnd });
		const source = latest();
		expect(source.url).toBe("/api/generations/g%2F1/events");

		source.emit("delta", { type: "delta", index: 0, text: "Hi", seq: 2 }, 2);
		source.emit(
			"error",
			{
				type: "error",
				error: { code: "x", message: "Boom" },
				content: null,
				seq: 3,
			},
			3,
		);
		expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
			"delta",
			"error",
		]);
		expect(onEnd).toHaveBeenCalledWith("terminal");
		expect(source.readyState).toBe(2);

		source.emit("delta", { type: "delta", index: 0, text: "x", seq: 4 }, 4);
		expect(onEvent).toHaveBeenCalledTimes(2);
	});

	it("delivers the LLM call and tool part events", () => {
		const onEvent = vi.fn();
		subscribeGeneration("g", { onEvent, onEnd: vi.fn() });
		const source = latest();
		source.emit(
			"llm-call-start",
			{ type: "llm-call-start", call: 0, elidedToolResults: 0, seq: 1 },
			1,
		);
		const part = {
			type: "tool-call",
			toolCallId: "c",
			toolName: "t",
			input: {},
		};
		source.emit("part", { type: "part", index: 0, part, seq: 2 }, 2);
		expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
			"llm-call-start",
			"part",
		]);
	});

	it("lets EventSource reconnect after a dropped connection", () => {
		const onEvent = vi.fn();
		const onEnd = vi.fn();
		subscribeGeneration("g", { onEvent, onEnd });
		latest().fail(0);
		expect(onEnd).not.toHaveBeenCalled();
		expect(onEvent).not.toHaveBeenCalled();
	});

	it("reports a refused connection", () => {
		const onEnd = vi.fn();
		subscribeGeneration("g", { onEvent: vi.fn(), onEnd });
		latest().fail(2);
		expect(onEnd).toHaveBeenCalledWith("failed");
	});

	it("drops events that do not match the event schema", () => {
		const onEvent = vi.fn();
		const onEnd = vi.fn();
		subscribeGeneration("g", { onEvent, onEnd });
		const source = latest();
		source.emit("delta", { type: "unknown", index: 0, text: "x", seq: 1 }, 1);
		source.emit("delta", { type: "delta", index: 0, seq: 2 }, 2);
		source.emit("delta", { type: "delta", index: 0, text: "x" }, 3);
		source.emit(
			"part",
			{ type: "part", index: 0, part: { type: "tool-call" }, seq: 4 },
			4,
		);
		source.emit("error", { type: "error", content: null, seq: 5 }, 5);
		expect(onEvent).not.toHaveBeenCalled();
		expect(onEnd).not.toHaveBeenCalled();
		expect(source.readyState).toBe(0);

		source.emit("delta", { type: "delta", index: 0, text: "ok", seq: 6 }, 6);
		expect(onEvent).toHaveBeenCalledWith({
			type: "delta",
			index: 0,
			text: "ok",
			seq: 6,
		});
	});

	it("ignores malformed data and stops after unsubscribing", () => {
		const onEvent = vi.fn();
		const unsubscribe = subscribeGeneration("g", { onEvent, onEnd: vi.fn() });
		const source = latest();
		source.dispatchEvent(new MessageEvent("delta", { data: "not json" }));
		source.emit("delta", { type: "bogus", seq: 1 }, 1);
		expect(onEvent).not.toHaveBeenCalled();
		unsubscribe();
		expect(source.readyState).toBe(2);
		source.emit("delta", { type: "delta", index: 0, text: "x", seq: 2 }, 2);
		expect(onEvent).not.toHaveBeenCalled();
	});
});
