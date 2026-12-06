import type { Locator, Page } from "@playwright/test";

// Locators for the parts of the app that most specs use.

export function sidebar(page: Page): Locator {
	return page.getByRole("region", { name: "Conversations" });
}

export function mainThread(page: Page): Locator {
	return page.getByRole("region", { name: "Main thread" });
}

// The composer's text box on the home page or the main thread (which comes
// before the aside pane's).
export function messageBox(page: Page): Locator {
	return page.getByRole("textbox", { name: "Message", exact: true }).first();
}

// The composer's form (text box, settings and Send / Stop).
export function composer(page: Page): Locator {
	return page.locator("form").filter({ has: messageBox(page) });
}

export function userMessages(page: Page): Locator {
	return mainThread(page).getByRole("article", { name: "User message" });
}

export function assistantMessages(page: Page): Locator {
	return mainThread(page).getByRole("article", { name: "Assistant message" });
}

// Types into the composer and sends.
export async function send(page: Page, text: string): Promise<void> {
	await messageBox(page).fill(text);
	await composer(page).getByRole("button", { name: "Send" }).click();
}

// Opens a message's "Regenerate" menu and picks `item`.
export async function chooseRegenerate(
	page: Page,
	message: Locator,
	item: "Regenerate" | "Regenerate with changes" = "Regenerate",
): Promise<void> {
	await message.getByRole("button", { name: "Regenerate" }).click();
	await page.getByRole("menuitem", { name: item, exact: true }).click();
}
