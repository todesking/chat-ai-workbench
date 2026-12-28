import type { Locator } from "@playwright/test";
import { expect, test } from "../src/fixtures.ts";
import { animationsFinished } from "../src/ui.ts";

const MESSAGE =
	"The configuration could not be written to the disk: no space left on device";

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("Not visible");
	return {
		left: box.x,
		right: box.x + box.width,
		top: box.y,
		bottom: box.y + box.height,
	};
}

// The text is beside the footer's buttons, or above or below them, and within
// the dialog.
async function expectClearOfButtons(dialog: Locator, text: Locator) {
	const outer = await boxOf(dialog);
	const box = await boxOf(text);
	expect(box.left).toBeGreaterThanOrEqual(outer.left);
	expect(box.right).toBeLessThanOrEqual(outer.right);
	expect(box.bottom).toBeLessThanOrEqual(outer.bottom);
	for (const name of ["Cancel", "Save"]) {
		const button = await boxOf(
			dialog.getByRole("button", { name, exact: true }),
		);
		expect(
			box.right <= button.left ||
				box.left >= button.right ||
				box.bottom <= button.top ||
				box.top >= button.bottom,
		).toBe(true);
	}
}

for (const [screen, size] of [
	["narrow", { width: 390, height: 844 }],
	["wide", { width: 1280, height: 900 }],
] as const) {
	test(`the errors of a large dialog are clear of its buttons (${screen})`, async ({
		page,
	}) => {
		await page.setViewportSize(size);
		await page.route("**/api/presets", (route) =>
			route.request().method() === "POST"
				? route.fulfill({
						status: 500,
						json: { error: { code: "internal", message: MESSAGE } },
					})
				: route.fallback(),
		);
		await page.goto("/settings/presets");
		await page.getByRole("button", { name: "Add preset" }).click();
		const dialog = page.getByRole("dialog", { name: "Add preset" });
		await animationsFinished(dialog);
		const save = dialog.getByRole("button", { name: "Save", exact: true });
		await save.click();
		const note = dialog.getByText("Fix the highlighted fields first.");
		await expect(note).toBeVisible();
		await expectClearOfButtons(dialog, note);

		await dialog.getByLabel("Name", { exact: true }).fill("Short answers");
		await dialog.getByLabel("Provider", { exact: true }).click();
		await page.getByRole("option").first().click();
		await dialog.getByRole("combobox", { name: "Model", exact: true }).click();
		await page.getByRole("option", { name: "fake-model" }).click();
		await expect(note).toBeHidden();
		await save.click();
		const alert = dialog.getByRole("alert");
		await expect(alert).toHaveText(MESSAGE);
		await expectClearOfButtons(dialog, alert);
	});
}
