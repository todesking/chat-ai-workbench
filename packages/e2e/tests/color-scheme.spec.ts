import type { Page } from "@playwright/test";
import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { assistantMessages } from "../src/ui.ts";

// The headless browser never hides a page by itself.
async function turn(page: Page, state: DocumentVisibilityState) {
	await page.evaluate((value) => {
		Object.defineProperty(document, "visibilityState", {
			value,
			configurable: true,
		});
		document.dispatchEvent(new Event("visibilitychange"));
	}, state);
}

test("keeps its colors while the page is hidden and takes the device's when shown", async ({
	page,
	api,
	llm,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	const conversation = await createConversation(api, { title: "Diagrams" });
	llm.reply("```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n```");
	await sendMessage(api, conversation.id, null, "Draw it");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const diagram = assistantMessages(page).locator("[data-mermaid-diagram] svg");
	await expect(diagram).toBeVisible();
	// A failure's toast stays until it is closed.
	await page.evaluate(() => {
		navigator.clipboard.writeText = () => Promise.reject(new Error("Denied"));
	});
	await page.getByRole("button", { name: "Copy", exact: true }).first().click();
	await expect(page.getByText("Denied")).toBeVisible();
	const toaster = page.locator("[data-sonner-toaster]");

	// Each drawing of a diagram has an ID of its own.
	const look = async () => ({
		background: await page
			.locator("body")
			.evaluate((body) => getComputedStyle(body).backgroundColor),
		diagram: await diagram.getAttribute("id"),
		toasts: await toaster.getAttribute("data-sonner-theme"),
	});
	const light = await look();
	expect(light.toasts).toBe("light");

	await turn(page, "hidden");
	await page.emulateMedia({ colorScheme: "dark" });
	expect(await look()).toEqual(light);
	await page.emulateMedia({ colorScheme: "light" });
	await turn(page, "visible");
	expect(await look()).toEqual(light);

	await turn(page, "hidden");
	await page.emulateMedia({ colorScheme: "dark" });
	await turn(page, "visible");
	await expect(toaster).toHaveAttribute("data-sonner-theme", "dark");
	await expect(diagram).not.toHaveAttribute("id", light.diagram ?? "");
	expect((await look()).background).not.toBe(light.background);
});
