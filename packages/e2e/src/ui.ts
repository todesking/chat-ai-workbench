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

// Opens the composer's generation settings dialog and returns it.
export async function openComposerSettings(page: Page): Promise<Locator> {
	await composer(page)
		.getByRole("button", { name: "Generation settings" })
		.click();
	return page.getByRole("dialog", { name: "Generation settings" });
}

// The model field (`ModelCombobox`) of a settings editor in `scope`.
export function modelField(scope: Locator): Locator {
	return scope.getByRole("combobox", { name: "Model", exact: true });
}

// The search box of the open model list.
export function modelSearch(page: Page): Locator {
	return page.getByRole("combobox", { name: "Search models" });
}

// The listed models of the open model list.
export function modelOptions(page: Page): Locator {
	return page
		.getByRole("listbox")
		.getByRole("option")
		.filter({ hasNotText: /^(Use ".*"|Clear the model)$/ });
}

// Picks `model` in the model field of the settings editor in `scope`.
export async function chooseModel(
	page: Page,
	scope: Locator,
	model: string,
): Promise<void> {
	await modelField(scope).click();
	await modelSearch(page).fill(model);
	await page.getByRole("option", { name: model, exact: true }).click();
}

// Opens a reply's generation details in the side panel and returns it.
export async function openGenerationDetails(
	page: Page,
	message: Locator,
): Promise<Locator> {
	await message.getByRole("button", { name: "Generation details" }).click();
	return page.getByRole("dialog", { name: "Generation details" });
}
