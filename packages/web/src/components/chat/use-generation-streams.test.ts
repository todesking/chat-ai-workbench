import type { GenerationEvent } from "@caw/core/shared";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GenerationStreamHandlers } from "../../lib/generation-stream.ts";
import {
	type GenerationEndHandler,
	RESUBSCRIBE_INITIAL_DELAY_MS,
	RESUBSCRIBE_MAX_DELAY_MS,
	useGenerationStreams,
} from "./use-generation-streams.ts";

type Subscription = {
	id: string;
	handlers: GenerationStreamHandlers;
	closed: boolean;
};

const streams = vi.hoisted(() => ({ subscriptions: [] as Subscription[] }));

vi.mock("../../lib/generation-stream.ts", () => ({
	subscribeGeneration: (id: string, handlers: GenerationStreamHandlers) => {
		const subscription: Subscription = { id, handlers, closed: false };
		streams.subscriptions.push(subscription);
		return () => {
			subscription.closed = true;
		};
	},
}));

function subscriptionsOf(id: string) {
	return streams.subscriptions.filter((s) => s.id === id);
}

function latest(id: string): Subscription {
	const subscription = subscriptionsOf(id).at(-1);
	if (subscription === undefined) throw new Error(`not subscribed: ${id}`);
	return subscription;
}

function emit(id: string, ...events: GenerationEvent[]) {
	act(() => {
		for (const event of events) latest(id).handlers.onEvent(event);
	});
}

function fail(id: string) {
	act(() => latest(id).handlers.onEnd("failed"));
}

const started: GenerationEvent = {
	seq: 1,
	type: "started",
	generationId: "g1",
	conversationId: "c1",
	purpose: "reply",
	messageId: "m1",
};
const partStart: GenerationEvent = {
	seq: 2,
	type: "part-start",
	index: 0,
	partType: "text",
};
const delta: GenerationEvent = { seq: 3, type: "delta", index: 0, text: "Hi" };

function render(ids: readonly string[], onEnd: GenerationEndHandler = vi.fn()) {
	return renderHook(
		({ generationIds }) => useGenerationStreams(generationIds, onEnd),
		{ initialProps: { generationIds: ids } },
	);
}

describe("useGenerationStreams", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		streams.subscriptions = [];
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("subscribes again with the same id after a failed stream", () => {
		const onEnd = vi.fn<GenerationEndHandler>();
		render(["g1"], onEnd);
		expect(subscriptionsOf("g1")).toHaveLength(1);

		fail("g1");
		expect(onEnd).toHaveBeenCalledWith("g1", "failed", undefined);
		act(() => vi.advanceTimersByTime(RESUBSCRIBE_INITIAL_DELAY_MS - 1));
		expect(subscriptionsOf("g1")).toHaveLength(1);
		act(() => vi.advanceTimersByTime(1));
		expect(subscriptionsOf("g1")).toHaveLength(2);
		expect(latest("g1").closed).toBe(false);
	});

	it("doubles the delay on each failure and resets it after an event", () => {
		render(["g1"]);
		const delays: number[] = [];
		const measure = () => {
			const before = subscriptionsOf("g1").length;
			let elapsed = 0;
			while (subscriptionsOf("g1").length === before) {
				act(() => vi.advanceTimersByTime(1000));
				elapsed += 1000;
			}
			delays.push(elapsed);
		};
		for (let i = 0; i < 7; i++) {
			fail("g1");
			measure();
		}
		expect(delays).toEqual([
			1000,
			2000,
			4000,
			8000,
			16000,
			RESUBSCRIBE_MAX_DELAY_MS,
			RESUBSCRIBE_MAX_DELAY_MS,
		]);

		emit("g1", started);
		fail("g1");
		measure();
		expect(delays.at(-1)).toBe(RESUBSCRIBE_INITIAL_DELAY_MS);
	});

	it("does not subscribe again once the id is no longer listed", () => {
		const { rerender } = render(["g1"]);
		fail("g1");
		rerender({ generationIds: [] });
		act(() => vi.advanceTimersByTime(RESUBSCRIBE_MAX_DELAY_MS));
		expect(subscriptionsOf("g1")).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does not wait for a pending resubscription when the id is listed again", () => {
		const { rerender } = render(["g1"]);
		fail("g1");
		rerender({ generationIds: [] });
		rerender({ generationIds: ["g1"] });
		expect(subscriptionsOf("g1")).toHaveLength(2);
		act(() => vi.advanceTimersByTime(RESUBSCRIBE_MAX_DELAY_MS));
		expect(subscriptionsOf("g1")).toHaveLength(2);
	});

	it("resets the live state when subscribing again", () => {
		const { result } = render(["g1"]);
		emit("g1", started, partStart, delta);
		expect(result.current.g1?.content).toEqual([{ type: "text", text: "Hi" }]);

		fail("g1");
		expect(result.current.g1?.content).toEqual([{ type: "text", text: "Hi" }]);
		act(() => vi.advanceTimersByTime(RESUBSCRIBE_INITIAL_DELAY_MS));
		expect(result.current.g1).toBeUndefined();

		// The server replays the retained events to the new subscription.
		emit("g1", started, partStart, delta);
		expect(result.current.g1?.content).toEqual([{ type: "text", text: "Hi" }]);
		expect(result.current.g1?.status).toBe("streaming");
	});

	it("does not subscribe again after a terminal event", () => {
		const onEnd = vi.fn<GenerationEndHandler>();
		render(["g1"], onEnd);
		act(() => latest("g1").handlers.onEnd("terminal"));
		expect(onEnd).toHaveBeenCalledWith("g1", "terminal", undefined);
		act(() => vi.advanceTimersByTime(RESUBSCRIBE_MAX_DELAY_MS));
		expect(subscriptionsOf("g1")).toHaveLength(1);
	});

	it("cancels a pending resubscription on unmount", () => {
		const { unmount } = render(["g1", "g2"]);
		fail("g1");
		unmount();
		expect(latest("g2").closed).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		act(() => vi.advanceTimersByTime(RESUBSCRIBE_MAX_DELAY_MS));
		expect(subscriptionsOf("g1")).toHaveLength(1);
	});
});
