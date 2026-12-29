import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	draggedSidebarWidth,
	readSidebarWidth,
	shownSidebarWidth,
	writeSidebarWidth,
} from "./sidebar-width.ts";

const KEY = "caw:sidebar-width";

describe("the kept sidebar width", () => {
	beforeEach(() => localStorage.clear());
	afterEach(() => localStorage.clear());

	it("is the default until one is written, and then that one", () => {
		expect(readSidebarWidth()).toBe(256);
		for (const width of [192, 300, 384.5, 480]) {
			writeSidebarWidth(width);
			expect(readSidebarWidth()).toBe(width);
		}
	});

	it("does not store the default", () => {
		writeSidebarWidth(300);
		writeSidebarWidth(256);
		expect(localStorage.getItem(KEY)).toBeNull();
		expect(readSidebarWidth()).toBe(256);
	});

	it.each(["", "wide", "300px", "NaN", "Infinity", "-300", "0", "191", "481"])(
		"is the default when %j is stored",
		(stored) => {
			localStorage.setItem(KEY, stored);
			expect(readSidebarWidth()).toBe(256);
		},
	);
});

describe("shownSidebarWidth", () => {
	it.each([
		{ width: 300, windowWidth: 1280, shown: 300 },
		{ width: 100, windowWidth: 1280, shown: 192 },
		{ width: 900, windowWidth: 1280, shown: 480 },
		{ width: 480, windowWidth: 960, shown: 480 },
		{ width: 480, windowWidth: 768, shown: 384 },
		{ width: 480, windowWidth: 769, shown: 384.5 },
		{ width: 300, windowWidth: 768, shown: 300 },
	])(
		"shows $width as $shown in a window of $windowWidth",
		({ width, windowWidth, shown }) => {
			expect(shownSidebarWidth(width, windowWidth)).toBe(shown);
		},
	);
});

describe("draggedSidebarWidth", () => {
	it("follows the pointer in whole pixels, within the limits", () => {
		expect(draggedSidebarWidth(256, 44, 1280)).toBe(300);
		expect(draggedSidebarWidth(256, 44.4, 1280)).toBe(300);
		expect(draggedSidebarWidth(256, -500, 1280)).toBe(192);
		expect(draggedSidebarWidth(256, 500, 1280)).toBe(480);
		expect(draggedSidebarWidth(256, 500, 800)).toBe(400);
	});

	it("starts from the width shown when less than the kept one is", () => {
		expect(draggedSidebarWidth(480, -10, 768)).toBe(374);
	});

	it("keeps the width when the drag does not change what is shown", () => {
		for (const windowWidth of [768, 769]) {
			expect(draggedSidebarWidth(480, 0, windowWidth)).toBe(480);
			expect(draggedSidebarWidth(480, 50, windowWidth)).toBe(480);
		}
	});
});
