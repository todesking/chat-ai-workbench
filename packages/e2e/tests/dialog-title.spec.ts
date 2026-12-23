import type { Locator } from "@playwright/test";
import { parseResponse } from "hono/client";
import { createProject } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { animationsFinished } from "../src/ui.ts";

// Lengths around where the first line reaches the close button, several lines,
// and a word too long for a line.
const NAMES = [
	...Array.from({ length: 24 }, (_, i) => "m ".repeat(i + 8).trim()),
	"Field notes and source documents of the East African coast survey",
	"word ".repeat(30).trim(),
	"a".repeat(120),
];

// How far the text of the dialog's heading and description gets under the
// close button, and how much room the heading leaves to it.
function measure(dialog: Locator) {
	return dialog.evaluate((element) => {
		const button = element
			.querySelector('[data-slot="dialog-close"]')
			?.getBoundingClientRect();
		const title = element.querySelector('[data-slot="dialog-title"]');
		const description = element.querySelector(
			'[data-slot="dialog-description"]',
		);
		if (!button || !title || !description) throw new Error("Not found");
		const under = [title, description].flatMap((text) => {
			const range = document.createRange();
			range.selectNodeContents(text);
			return [...range.getClientRects()].filter(
				(rect) =>
					rect.right > button.left &&
					rect.left < button.right &&
					rect.bottom > button.top &&
					rect.top < button.bottom,
			);
		});
		const padding = Number.parseFloat(getComputedStyle(title).paddingRight);
		return {
			under: under.length,
			room: button.left - (title.getBoundingClientRect().right - padding),
		};
	});
}

for (const [screen, size] of [
	["narrow", { width: 390, height: 844 }],
	["wide", { width: 1280, height: 900 }],
] as const) {
	test(`a dialog's heading stays clear of the close button (${screen})`, async ({
		api,
		page,
	}) => {
		await page.setViewportSize(size);
		const { id } = await createProject(api, "Survey");
		await page.goto(`/p/${id}`);
		await page.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Delete project" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("moved to the trash");
		await animationsFinished(dialog);
		for (const name of NAMES) {
			await parseResponse(
				api.api.projects[":id"].$patch({ param: { id }, json: { name } }),
			);
			await expect(dialog.getByRole("heading")).toHaveText(`Delete "${name}"?`);
			const { under, room } = await measure(dialog);
			expect(under, name).toBe(0);
			expect(room, name).toBeGreaterThanOrEqual(0);
		}
	});
}
