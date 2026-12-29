import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { forgetChosenField, inChosenField } from "./chosen-field.ts";

let field: HTMLInputElement;

beforeEach(() => {
	field = document.createElement("input");
	document.body.append(field);
	forgetChosenField();
});

afterEach(() => {
	document.body.replaceChildren();
});

it("tells of a field focused since the page started to open", () => {
	expect(inChosenField()).toBe(false);
	field.focus();
	expect(inChosenField()).toBe(true);
	field.blur();
	expect(inChosenField()).toBe(false);
});

it("does not count a field focused before, until it is used again", () => {
	for (const use of [fireEvent.pointerDown, fireEvent.input]) {
		field.focus();
		forgetChosenField();
		expect(inChosenField()).toBe(false);
		use(field);
		expect(inChosenField()).toBe(true);
	}
});

it("does not count a button", () => {
	const button = document.createElement("button");
	document.body.append(button);
	button.focus();
	expect(inChosenField()).toBe(false);
});
