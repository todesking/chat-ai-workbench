import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeAppEvents } from "../../lib/app-event-stream.ts";
import { appEvents, mockApi, Reply, renderApp } from "../../test-utils.tsx";
import {
	RECONNECT_INITIAL_DELAY_MS,
	RECONNECT_MAX_DELAY_MS,
} from "./use-app-events.ts";

let visibility: DocumentVisibilityState;

function setVisibility(state: DocumentVisibilityState) {
	visibility = state;
	document.dispatchEvent(new Event("visibilitychange"));
}

const subscriptions = () => vi.mocked(subscribeAppEvents).mock.calls.length;

describe("useAppEvents", () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		visibility = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(
			() => visibility,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("fetches the data again whenever the stream opens", async () => {
		const api = mockApi();
		await renderApp("/settings/general");
		const loads = (path: string) =>
			api.requests.filter((r) => r.path === path).length;
		await waitFor(() => expect(loads("/api/conversations")).toBe(1));
		await waitFor(() => expect(loads("/api/config/app")).toBe(1));
		for (const count of [2, 3]) {
			appEvents().onOpen();
			await waitFor(() => expect(loads("/api/conversations")).toBe(count));
			await waitFor(() => expect(loads("/api/config/app")).toBe(count));
		}
		expect(subscriptions()).toBe(1);
	});

	// A server that can be taken down, for the health check only.
	function mockHealth(up: boolean) {
		const server = { up };
		const api = mockApi([
			[
				"GET",
				/^\/api\/health$/,
				() =>
					server.up
						? { status: "ok" }
						: new Reply(502, {
								error: { code: "bad_gateway", message: "Down" },
							}),
			],
		]);
		const checks = () =>
			api.requests.filter((r) => r.path === "/api/health").length;
		return { server, checks };
	}

	it("shows the server as connected once the stream opens after a failed check", async () => {
		const { server } = mockHealth(false);
		await renderApp("/settings/general");
		await screen.findByText(/^Server unavailable/);
		server.up = true;
		appEvents().onOpen();
		await screen.findByText("Server connected");
	});

	it.each([
		["dropped", () => appEvents().onDrop()],
		["refused", () => appEvents().onFail()],
	])("checks the server again when the stream is %s", async (_, lose) => {
		const { server } = mockHealth(true);
		await renderApp("/settings/general");
		appEvents().onOpen();
		await screen.findByText("Server connected");

		server.up = false;
		lose();
		await screen.findByText(/^Server unavailable/);

		server.up = true;
		appEvents().onOpen();
		await screen.findByText("Server connected");
	});

	it("lets a running check finish while reconnecting keeps failing", async () => {
		const { server, checks } = mockHealth(true);
		await renderApp("/settings/general");
		await screen.findByText("Server connected");
		const before = checks();

		server.up = false;
		// More often than the check's retries, for longer than they take.
		for (let count = 0; count < 10; count++) {
			appEvents().onDrop();
			await vi.advanceTimersByTimeAsync(500);
		}
		expect(screen.getByText(/^Server unavailable/)).toBeInTheDocument();
		expect(checks()).toBeGreaterThan(before);
	});

	it("does not check the server when it disconnects a hidden page", async () => {
		const { checks } = mockHealth(true);
		await renderApp("/settings/general");
		await screen.findByText("Server connected");
		const before = checks();
		setVisibility("hidden");
		await vi.advanceTimersByTimeAsync(RECONNECT_MAX_DELAY_MS);
		expect(checks()).toBe(before);
	});

	it("is connected only while the page is visible", async () => {
		const api = mockApi();
		const { unmount } = await renderApp("/settings/general");
		const loads = () =>
			api.requests.filter((r) => r.path === "/api/conversations").length;
		await waitFor(() => expect(loads()).toBe(1));
		const first = appEvents();
		expect(first.unsubscribe).not.toHaveBeenCalled();

		first.onEvent({ type: "conversation", id: "c1", detail: false });
		setVisibility("hidden");
		expect(first.unsubscribe).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(RECONNECT_MAX_DELAY_MS);
		expect(subscriptions()).toBe(1);
		expect(loads()).toBe(1);

		setVisibility("visible");
		expect(subscriptions()).toBe(2);
		const second = appEvents();
		second.onOpen();
		await waitFor(() => expect(loads()).toBe(2));

		unmount();
		expect(second.unsubscribe).toHaveBeenCalledTimes(1);
		setVisibility("hidden");
		setVisibility("visible");
		expect(subscriptions()).toBe(2);
	});

	it("does not connect a page opened in the background until it is shown", async () => {
		visibility = "hidden";
		mockApi();
		await renderApp("/settings/general");
		expect(subscriptions()).toBe(0);
		setVisibility("visible");
		expect(subscriptions()).toBe(1);
	});

	it("subscribes again after growing delays while connections are refused", async () => {
		mockApi();
		await renderApp("/settings/general");
		let delay = RECONNECT_INITIAL_DELAY_MS;
		for (let count = 1; count < 8; count++) {
			expect(subscriptions()).toBe(count);
			appEvents().onFail();
			// The fake clock also follows the real one, hence the margin.
			await vi.advanceTimersByTimeAsync(delay - 500);
			expect(subscriptions()).toBe(count);
			await vi.advanceTimersByTimeAsync(500);
			delay = Math.min(delay * 2, RECONNECT_MAX_DELAY_MS);
		}

		// A connection resets the delay.
		appEvents().onOpen();
		appEvents().onFail();
		await vi.advanceTimersByTimeAsync(RECONNECT_INITIAL_DELAY_MS);
		expect(subscriptions()).toBe(9);

		appEvents().onFail();
		setVisibility("hidden");
		await vi.advanceTimersByTimeAsync(RECONNECT_MAX_DELAY_MS);
		expect(subscriptions()).toBe(9);
	});
});
