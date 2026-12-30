import { expect, type Locator, type Page } from "@playwright/test";

// Has the page act as in Vivaldi, which takes the focus out of a text field
// when a keydown of Escape has got through the page, even during an IME
// conversion and whether or not its default was prevented. Call it before
// opening the page.
export async function blurOnEscape(page: Page): Promise<void> {
	await page.addInitScript(() => {
		window.addEventListener("keydown", ({ key }) => {
			const focused = document.activeElement;
			if (key === "Escape" && focused instanceof HTMLElement) focused.blur();
		});
		// For `cancelConversion`. It comes before the app's own listeners, which
		// may stop the event.
		window.addEventListener(
			"keydown",
			({ key, isComposing }) => {
				document.documentElement.dataset.lastKey = `${key}:${isComposing}`;
			},
			{ capture: true },
		);
	});
}

// Has the browser itself make the events of a conversion in `field`, which has
// the focus, that is cancelled with Escape: the keydown comes while composing,
// the keyup after its end. Needs `blurOnEscape`.
export async function cancelConversion(
	page: Page,
	field: Locator,
): Promise<void> {
	const before = await field.inputValue();
	const cdp = await page.context().newCDPSession(page);
	const compose = (text: string) =>
		cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
	const escapeKey = { key: "Escape", code: "Escape" };
	await compose("にほん");
	await expect(field).toHaveValue(`${before}にほん`);
	await cdp.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		windowsVirtualKeyCode: 229,
		...escapeKey,
	});
	await compose("");
	await cdp.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		windowsVirtualKeyCode: 27,
		...escapeKey,
	});
	await expect(page.locator("html")).toHaveAttribute(
		"data-last-key",
		"Escape:true",
	);
}
