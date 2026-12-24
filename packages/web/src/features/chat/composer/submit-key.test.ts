import { describe, expect, it } from "vitest";
import {
	isSubmitKey,
	type SubmitKeyEvent,
	submitKeyDescription,
	submitKeyHint,
} from "./submit-key.ts";

function key(overrides: Partial<SubmitKeyEvent> = {}): SubmitKeyEvent {
	return {
		key: "Enter",
		metaKey: false,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
		isComposing: false,
		...overrides,
	};
}

describe("isSubmitKey", () => {
	describe("mod+enter (default)", () => {
		it("submits on Cmd+Enter and Ctrl+Enter", () => {
			expect(isSubmitKey(key({ metaKey: true }), "mod+enter")).toBe(true);
			expect(isSubmitKey(key({ ctrlKey: true }), "mod+enter")).toBe(true);
		});

		it("inserts a new line on Enter and Shift+Enter", () => {
			expect(isSubmitKey(key(), "mod+enter")).toBe(false);
			expect(isSubmitKey(key({ shiftKey: true }), "mod+enter")).toBe(false);
		});
	});

	describe("enter", () => {
		it("submits on Enter", () => {
			expect(isSubmitKey(key(), "enter")).toBe(true);
			expect(isSubmitKey(key({ metaKey: true }), "enter")).toBe(true);
		});

		it("inserts a new line on Shift+Enter", () => {
			expect(isSubmitKey(key({ shiftKey: true }), "enter")).toBe(false);
		});
	});

	it.each(["mod+enter", "enter"] as const)(
		"never submits while an IME is composing (%s)",
		(submitKey) => {
			for (const event of [
				key({ isComposing: true }),
				key({ isComposing: true, metaKey: true }),
				key({ isComposing: true, ctrlKey: true }),
				key({ keyCode: 229 }),
				key({ keyCode: 229, metaKey: true }),
			]) {
				expect(isSubmitKey(event, submitKey)).toBe(false);
			}
		},
	);

	it("ignores other keys", () => {
		expect(isSubmitKey(key({ key: "a", metaKey: true }), "mod+enter")).toBe(
			false,
		);
		expect(isSubmitKey(key({ key: "a" }), "enter")).toBe(false);
	});
});

describe("submitKeyHint", () => {
	it("is short and the description explains the new line", () => {
		expect(submitKeyHint("mod+enter")).toBe("Cmd/Ctrl + Enter");
		expect(submitKeyHint("enter")).toBe("Enter");
		expect(submitKeyDescription("enter")).toBe(
			"Enter to send, Shift+Enter for a new line",
		);
		expect(submitKeyDescription("mod+enter")).toBe("Cmd/Ctrl+Enter to send");
	});
});
