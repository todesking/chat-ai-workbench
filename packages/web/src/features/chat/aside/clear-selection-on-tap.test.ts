import { createEvent, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearSelectionOnTap } from "./clear-selection-on-tap.ts";

let stop: () => void;
let kept: HTMLElement;
let text: HTMLElement;
let other: HTMLElement;

function paragraph(content: string): HTMLElement {
	const element = document.createElement("p");
	element.textContent = content;
	document.body.append(element);
	return element;
}

beforeEach(() => {
	text = paragraph("Selected text");
	other = paragraph("Other text");
	kept = paragraph("Kept");
	stop = clearSelectionOnTap((target) => kept.contains(target));
	document.getSelection()?.selectAllChildren(text);
});

afterEach(() => {
	stop();
	vi.restoreAllMocks();
	document.getSelection()?.removeAllRanges();
	document.body.replaceChildren();
});

type Init = {
	at?: number;
	pointerType?: string;
	pointerId?: number;
	isPrimary?: boolean;
	clientX?: number;
	clientY?: number;
};

function fire(
	type: "pointerDown" | "pointerUp" | "pointerCancel",
	target: HTMLElement,
	{ at = 1000, ...init }: Init = {},
) {
	const event = createEvent[type](target, {
		pointerId: 1,
		pointerType: "touch",
		isPrimary: true,
		clientX: 100,
		clientY: 100,
		...init,
	});
	Object.defineProperty(event, "timeStamp", { value: at });
	fireEvent(target, event);
}

const selected = () => document.getSelection()?.toString();

it("clears the selection on a tap", () => {
	fire("pointerDown", other);
	expect(selected()).toBe("Selected text");
	fire("pointerUp", other, { at: 1100, clientX: 103 });
	expect(selected()).toBe("");
	// Nothing is left to clear.
	fire("pointerDown", other);
	fire("pointerUp", other);
	expect(selected()).toBe("");
});

it.each<[string, () => void]>([
	[
		"a click of a mouse",
		() => {
			fire("pointerDown", other, { pointerType: "mouse" });
			fire("pointerUp", other, { pointerType: "mouse" });
		},
	],
	[
		"a tap on what is kept",
		() => {
			fire("pointerDown", kept);
			fire("pointerUp", kept);
		},
	],
	[
		"a long press",
		() => {
			fire("pointerDown", other);
			fire("pointerUp", other, { at: 1600 });
		},
	],
	[
		"a drag",
		() => {
			fire("pointerDown", other);
			fire("pointerUp", other, { at: 1100, clientY: 120 });
		},
	],
	[
		"a scroll",
		() => {
			fire("pointerDown", other);
			fire("pointerCancel", other);
			fire("pointerUp", other);
		},
	],
	[
		"a touch of two fingers",
		() => {
			fire("pointerDown", other);
			fire("pointerDown", other, { pointerId: 2, isPrimary: false });
			fire("pointerUp", other, { pointerId: 2, isPrimary: false });
			fire("pointerUp", other);
		},
	],
])("keeps the selection on %s", (_, act) => {
	act();
	expect(selected()).toBe("Selected text");
});

it("keeps what the browser selects during the tap", () => {
	fire("pointerDown", other);
	document.getSelection()?.selectAllChildren(other);
	fire("pointerUp", other);
	expect(selected()).toBe("Other text");
});

it("leaves taps on the selection and its handles to the browser", () => {
	const rect = new DOMRect(50, 80, 100, 20);
	const original = Range.prototype.getClientRects;
	Range.prototype.getClientRects = () =>
		Object.assign([rect], { item: () => rect });
	try {
		for (const [clientX, clientY] of [
			[100, 90],
			[50, 70],
			[150, 110],
		]) {
			fire("pointerDown", text, { clientX, clientY });
			fire("pointerUp", text, { clientX, clientY });
			expect(selected()).toBe("Selected text");
		}
		fire("pointerDown", text, { clientX: 100, clientY: 130 });
		fire("pointerUp", text, { clientX: 100, clientY: 130 });
		expect(selected()).toBe("");
	} finally {
		Range.prototype.getClientRects = original;
	}
});
