import type { Page } from "@playwright/test";
import { type ApiClient, createConversation } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	chooseConversationAction,
	sidebar,
} from "../src/ui.ts";

const TITLE = "Ferries and timetables ".repeat(6).trim();

// Has the renaming of a conversation fail after its dialog was closed; the
// function returned lets it fail.
async function renameFailingLater(page: Page, api: ApiClient) {
	await createConversation(api, { title: TITLE });
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/api/conversations/*", async (route) => {
		if (route.request().method() !== "PATCH") return route.continue();
		await held;
		await route.fulfill({
			status: 500,
			json: {
				error: { code: "internal", message: "The disk is full. ".repeat(8) },
			},
		});
	});
	await page.goto("/");
	const open = page.getByRole("button", { name: "Open sidebar" });
	await expect(sidebar(page).or(open)).toBeVisible();
	if (await open.isVisible()) await open.click();
	await chooseConversationAction(page, TITLE, "Rename…");
	const dialog = page.getByRole("dialog", { name: "Rename conversation" });
	await dialog.getByLabel("Title").fill("Harbour");
	await dialog.getByRole("button", { name: "Save" }).click();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	return release;
}

for (const [screen, width] of [
	["wide", 1280],
	["narrow", 390],
] as const) {
	test(`the toast of a failure is closed with its button, also over a dialog (${screen})`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width, height: 844 });
		const fail = await renameFailingLater(page, api);
		// A click outside closes this dialog, but one on the toast does not.
		await chooseConversationAction(page, TITLE, "Move to project…");
		const dialog = page.getByRole("dialog", { name: "Move to project" });
		await expect(dialog).toBeVisible();
		fail();

		const toast = page.locator("[data-sonner-toast]");
		await expect(toast).toBeVisible();
		await animationsFinished(toast);
		const close = toast.getByRole("button", { name: "Close", exact: true });
		const button = await close.boundingBox();
		const text = await toast.locator("[data-content]").boundingBox();
		if (button === null || text === null) throw new Error("Not visible");
		expect(button.x).toBeGreaterThanOrEqual(text.x + text.width);

		await toast.locator("[data-title]").click();
		await close.click();
		await expect(toast).toHaveCount(0);
		await expect(dialog).toHaveAttribute("data-state", "open");
		await expect(dialog.getByRole("combobox")).toBeFocused();
	});
}
