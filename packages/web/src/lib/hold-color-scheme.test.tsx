import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdColorSchemeWhileHidden } from "./hold-color-scheme.ts";
import { DARK_QUERY, useColorScheme } from "./use-color-scheme.ts";

const root = document.documentElement;
let dark: boolean;
let visibility: DocumentVisibilityState;
let lists: EventTarget[];
let stop: () => void;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["performance"] });
	dark = false;
	visibility = "visible";
	lists = [];
	vi.stubGlobal("matchMedia", (query: string) => {
		const list = new EventTarget();
		lists.push(list);
		return Object.defineProperty(list, "matches", {
			get: () => query === DARK_QUERY && dark,
		});
	});
	vi.spyOn(document, "visibilityState", "get").mockImplementation(
		() => visibility,
	);
	stop = holdColorSchemeWhileHidden();
});

afterEach(() => {
	stop();
	delete root.dataset.theme;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

// Async, as useColorScheme hears of `data-theme` in a microtask.
async function prefer(scheme: "light" | "dark") {
	await act(async () => {
		dark = scheme === "dark";
		for (const list of lists) list.dispatchEvent(new Event("change"));
	});
}

async function turn(state: DocumentVisibilityState) {
	await act(async () => {
		visibility = state;
		document.dispatchEvent(new Event("visibilitychange"));
	});
}

it("holds the scheme while the page is hidden and follows the device again after", async () => {
	const rendered: string[] = [];
	const { result } = renderHook(() => {
		const scheme = useColorScheme();
		rendered.push(scheme);
		return scheme;
	});
	expect(root).not.toHaveAttribute("data-theme");

	await turn("hidden");
	expect(root).toHaveAttribute("data-theme", "light");
	await prefer("dark");
	expect(root).toHaveAttribute("data-theme", "light");
	await prefer("light");
	await turn("visible");
	expect(root).not.toHaveAttribute("data-theme");
	expect(new Set(rendered)).toEqual(new Set(["light"]));

	await turn("hidden");
	await prefer("dark");
	expect(result.current).toBe("light");
	await turn("visible");
	expect(root).not.toHaveAttribute("data-theme");
	expect(result.current).toBe("dark");
});

it("holds a scheme the device changed to while the page was shown", async () => {
	await prefer("dark");
	vi.advanceTimersByTime(1_000);
	await turn("hidden");
	expect(root).toHaveAttribute("data-theme", "dark");
	await prefer("light");
	expect(root).toHaveAttribute("data-theme", "dark");
});

it("does not hold a scheme that has switched before the page hears of it", async () => {
	dark = true;
	await turn("hidden");
	expect(root).toHaveAttribute("data-theme", "light");
});

it("does not hold a scheme switched to just before the page is hidden", async () => {
	vi.advanceTimersByTime(5_000);
	await prefer("dark");
	await prefer("light");
	await prefer("dark");
	vi.advanceTimersByTime(100);
	await turn("hidden");
	expect(root).toHaveAttribute("data-theme", "light");

	// Nor when it is hidden again right after it was shown.
	vi.advanceTimersByTime(60_000);
	await prefer("light");
	await turn("visible");
	await turn("hidden");
	expect(root).toHaveAttribute("data-theme", "light");
});
