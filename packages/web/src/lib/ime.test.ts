import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// test-setup.ts has called stopComposingEscape.

let field: HTMLInputElement;
const onKeyDown = vi.fn();
const targets = () => [window, document, field];

beforeEach(() => {
	field = document.body.appendChild(document.createElement("input"));
	for (const target of targets()) {
		target.addEventListener("keydown", onKeyDown, { capture: true });
		target.addEventListener("keydown", onKeyDown);
	}
});

afterEach(() => {
	for (const target of targets()) {
		target.removeEventListener("keydown", onKeyDown, { capture: true });
		target.removeEventListener("keydown", onKeyDown);
	}
	field.remove();
	onKeyDown.mockClear();
});

it("stops the Escape that cancels a conversion, without preventing its default", () => {
	fireEvent.compositionStart(field);
	// False when the default was prevented.
	expect(fireEvent.keyDown(field, { key: "Escape", isComposing: true })).toBe(
		true,
	);
	expect(onKeyDown).not.toHaveBeenCalled();
});

it("stops it in Safari, where it comes after the conversion's end", () => {
	fireEvent.compositionStart(field);
	fireEvent.compositionEnd(field);
	const init = { key: "Escape", isComposing: false, keyCode: 229 };
	expect(fireEvent.keyDown(field, init)).toBe(true);
	expect(onKeyDown).not.toHaveBeenCalled();
});

it.each([
	{ key: "Escape", keyCode: 27 },
	{ key: "Enter", isComposing: true },
	{ key: "Enter", keyCode: 229 },
])("lets other keys through (%o)", (init) => {
	fireEvent.keyDown(field, init);
	expect(onKeyDown).toHaveBeenCalledTimes(2 * targets().length);
});
