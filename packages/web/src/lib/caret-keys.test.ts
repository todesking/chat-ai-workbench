import { expect, test, vi } from "vitest";
import { releaseScrollingForCaretKeys } from "./caret-keys.ts";

test("marks the page only while Home or End takes effect", () => {
	vi.useFakeTimers();
	releaseScrollingForCaretKeys();
	const { dataset } = document.documentElement;
	const press = (key: string) =>
		document.body.dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true }),
		);

	press("a");
	expect(dataset.caretKey).toBeUndefined();
	for (const key of ["Home", "End"]) {
		press(key);
		expect(dataset.caretKey).toBe("");
		vi.runAllTimers();
		expect(dataset.caretKey).toBeUndefined();
	}
	vi.useRealTimers();
});
