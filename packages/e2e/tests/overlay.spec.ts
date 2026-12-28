import type { Page } from "@playwright/test";
import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	assistantMessages,
	chooseConversationAction,
	openGenerationDetails,
} from "../src/ui.ts";

function backdropFilter(page: Page, slot: string): Promise<string> {
	return page
		.locator(`[data-slot=${slot}]`)
		.evaluate((element) => getComputedStyle(element).backdropFilter);
}

test("blurs the page behind a dialog but not behind a sheet", async ({
	page,
	api,
	llm,
}) => {
	llm.reply("At seven.");
	const { id } = await createConversation(api, { title: "Ferries" });
	await sendMessage(api, id, null, "When do the ferries leave?");
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);

	const details = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	await expect(details).toBeVisible();
	expect(await backdropFilter(page, "sheet-overlay")).toBe("none");
	await page.keyboard.press("Escape");
	await expect(details).toBeHidden();

	await chooseConversationAction(page, "Ferries", "Rename…");
	await expect(
		page.getByRole("dialog", { name: "Rename conversation" }),
	).toBeVisible();
	expect(await backdropFilter(page, "dialog-overlay")).toMatch(/^blur\(/);
});
