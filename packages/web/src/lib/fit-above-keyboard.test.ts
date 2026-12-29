import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fitAboveKeyboard } from "./fit-above-keyboard.ts";

const WINDOW_HEIGHT = 746;
const ABOVE_KEYBOARD = 340;

let viewport: EventTarget & {
	height: number;
	offsetTop: number;
	scale: number;
};
let box: HTMLElement;
let field: HTMLTextAreaElement;
let stop: (() => void) | undefined;

beforeEach(() => {
	vi.useFakeTimers();
	viewport = Object.assign(new EventTarget(), {
		height: WINDOW_HEIGHT,
		offsetTop: 0,
		scale: 1,
	});
	vi.stubGlobal("visualViewport", viewport);
	vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
		WINDOW_HEIGHT,
	);
	document.body.innerHTML =
		"<div><textarea></textarea><button></button></div><input>";
	box = document.body.querySelector("div") as HTMLElement;
	field = box.querySelector("textarea") as HTMLTextAreaElement;
	stop = fitAboveKeyboard(box);
});

afterEach(() => {
	stop?.();
	document.body.innerHTML = "";
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function change(values: Partial<typeof viewport>) {
	Object.assign(viewport, values);
	viewport.dispatchEvent(new Event("resize"));
	viewport.dispatchEvent(new Event("scroll"));
	vi.advanceTimersToNextFrame();
}

function openKeyboard(offsetTop = 0) {
	field.focus();
	vi.advanceTimersToNextFrame();
	change({ height: ABOVE_KEYBOARD, offsetTop });
}

function expectFull() {
	expect(box.style).toHaveLength(0);
	expect(box).not.toHaveAttribute("data-above-keyboard");
}

function expectFitted(height: number, top = 0) {
	expect(box.style.height).toBe(`${height}px`);
	expect(box.style.top).toBe(`${top}px`);
	expect(box).toHaveAttribute("data-above-keyboard");
}

it("fits the box above the keyboard and gives it its height back", () => {
	field.focus();
	vi.advanceTimersToNextFrame();
	expectFull();
	change({ height: ABOVE_KEYBOARD });
	expectFitted(ABOVE_KEYBOARD);
	// Another keyboard, then one closed with the focus still in the field.
	change({ height: ABOVE_KEYBOARD - 50 });
	expectFitted(ABOVE_KEYBOARD - 50);
	change({ height: WINDOW_HEIGHT });
	expectFull();
});

it("follows the visual viewport as it moves", () => {
	openKeyboard(120);
	expectFitted(ABOVE_KEYBOARD, 120);
	change({ offsetTop: 30 });
	expectFitted(ABOVE_KEYBOARD, 30);
	change({ offsetTop: -10 });
	expectFitted(ABOVE_KEYBOARD, 0);
});

it("does not change the height when the page is zoomed", () => {
	field.focus();
	change({ height: WINDOW_HEIGHT / 2, offsetTop: 100, scale: 2 });
	expectFull();
	change({ height: WINDOW_HEIGHT, offsetTop: 0, scale: 1 });
	expectFull();

	change({ height: ABOVE_KEYBOARD });
	change({ height: ABOVE_KEYBOARD / 2, offsetTop: 100, scale: 2 });
	expectFitted(ABOVE_KEYBOARD);
	field.blur();
	vi.advanceTimersToNextFrame();
	expectFull();
});

it("ignores a viewport left low or moved after the keyboard has closed", () => {
	openKeyboard(120);
	field.blur();
	vi.advanceTimersToNextFrame();
	expectFull();
	change({ height: WINDOW_HEIGHT - 24, offsetTop: 24 });
	expectFull();

	// The focus given back by the page opens no keyboard.
	vi.advanceTimersByTime(2_000);
	field.focus();
	vi.advanceTimersToNextFrame();
	expectFull();
	change({ height: ABOVE_KEYBOARD, offsetTop: 0 });
	expectFitted(ABOVE_KEYBOARD);
});

it("fits again when the focus comes back before the keyboard has closed", () => {
	openKeyboard();
	field.blur();
	vi.advanceTimersToNextFrame();
	expectFull();
	vi.advanceTimersByTime(200);
	field.focus();
	vi.advanceTimersToNextFrame();
	expectFitted(ABOVE_KEYBOARD);
});

it("leaves the box in place until a tap that takes the focus is over", () => {
	openKeyboard();
	box.querySelector("button")?.focus();
	expectFitted(ABOVE_KEYBOARD);
	vi.advanceTimersToNextFrame();
	expectFull();
});

it("leaves the box alone for a field outside it", () => {
	document.body.querySelector("input")?.focus();
	change({ height: ABOVE_KEYBOARD });
	expectFull();
});

it("shows the field when the height changes, not as the viewport moves", () => {
	const scrollIntoView = vi.spyOn(field, "scrollIntoView");
	openKeyboard();
	expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
	change({ offsetTop: 50 });
	expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

it("does nothing without a visual viewport", () => {
	vi.stubGlobal("visualViewport", null);
	expect(fitAboveKeyboard(box)).toBeUndefined();
});
