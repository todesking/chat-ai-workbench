import { describe, expect, it } from "vitest";
import { AppEventBus, type AppEventObserver } from "./app-event-bus.ts";
import type { AppEvent } from "./shared/app-events.ts";

const config: AppEvent = { type: "config" };

function recorder() {
	const events: AppEvent[] = [];
	const state = { ends: 0 };
	const observer: AppEventObserver = {
		onEvent: (event) => events.push(event),
		onEnd: () => {
			state.ends++;
		},
	};
	return { events, state, observer };
}

describe("AppEventBus", () => {
	it("delivers events to the subscribers of the moment only", () => {
		const bus = new AppEventBus();
		const early = recorder();
		const late = recorder();
		const unsubscribe = bus.subscribe(early.observer);
		bus.publish(config);
		bus.subscribe(late.observer);
		bus.publish({ type: "chatgpt", provider: "p" });
		unsubscribe();
		bus.publish(config);
		expect(early.events).toEqual([config, { type: "chatgpt", provider: "p" }]);
		expect(late.events).toEqual([{ type: "chatgpt", provider: "p" }, config]);
		expect(early.state.ends).toBe(0);
		expect(bus.subscriberCount).toBe(1);
	});

	it("keeps a failing subscriber from affecting the others and the publisher", () => {
		const warnings: string[] = [];
		const bus = new AppEventBus({
			logger: { warn: (message) => warnings.push(message) },
		});
		const fail = () => {
			throw new Error("broken");
		};
		bus.subscribe({ onEvent: fail, onEnd: fail });
		const other = recorder();
		bus.subscribe(other.observer);
		bus.publish(config);
		bus.close();
		expect(other.events).toEqual([config]);
		expect(other.state.ends).toBe(1);
		expect(warnings).toEqual([
			"App event subscriber failed: broken",
			"App event subscriber failed: broken",
		]);
	});

	it("ends the subscriptions when closed, and later ones at once", () => {
		const bus = new AppEventBus();
		const before = recorder();
		bus.subscribe(before.observer);
		bus.close();
		const after = recorder();
		bus.subscribe(after.observer);
		bus.publish(config);
		for (const { events, state } of [before, after]) {
			expect(events).toEqual([]);
			expect(state.ends).toBe(1);
		}
		expect(bus.subscriberCount).toBe(0);
	});
});
