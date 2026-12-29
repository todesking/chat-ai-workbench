import { expect, type Locator, type Page } from "@playwright/test";

// Locators for the parts of the app that most specs use.

export function sidebar(page: Page): Locator {
	return page.getByRole("region", { name: "Conversations" });
}

// What is dragged to change the width of the sidebar beside the page.
export function sidebarEdge(page: Page): Locator {
	return page.getByRole("separator", { name: "Edge of the sidebar" });
}

// The sidebar's projects section, with its links, the fold button
// ("Projects") and "New project".
export function projectsSection(page: Page): Locator {
	return page.getByRole("region", { name: "Projects" });
}

// Moves the project shown on the project page to the trash, through its
// menu and the confirmation.
export async function deleteOpenProject(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Project actions" }).click();
	await page.getByRole("menuitem", { name: "Delete…" }).click();
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Delete project" })
		.click();
}

// The trash page's lists of projects and of conversations; their items are
// named after the projects and the conversations' titles.
export function trashProjects(page: Page): Locator {
	return page.getByRole("list", { name: "Deleted projects" });
}

export function trashConversations(page: Page): Locator {
	return page.getByRole("list", { name: "Deleted conversations" });
}

// Opens the menu of a conversation in the sidebar's list and picks `item`.
export async function chooseConversationAction(
	page: Page,
	title: string,
	item: string,
): Promise<void> {
	await sidebar(page)
		.getByRole("button", { name: `Actions for ${title}` })
		.click();
	await page.getByRole("menuitem", { name: item, exact: true }).click();
}

// Opens the menu of a project in the sidebar's list and picks `item`.
export async function chooseProjectAction(
	page: Page,
	name: string,
	item: string,
): Promise<void> {
	await projectsSection(page)
		.getByRole("button", { name: `Actions for ${name}` })
		.click();
	await page.getByRole("menuitem", { name: item, exact: true }).click();
}

// Has menus take a second to close, as on a busy machine, so that a test
// can act before what follows their closing. Call it once the page is loaded.
export async function closeMenusSlowly(page: Page): Promise<void> {
	await page.addStyleTag({
		content:
			"[data-slot=dropdown-menu-content][data-state=closed] { animation-duration: 1s !important; }",
	});
}

// The button of the menu in the header of the open conversation.
export function conversationActions(page: Page): Locator {
	return mainThread(page).getByRole("button", { name: "Conversation actions" });
}

export function mainThread(page: Page): Locator {
	return page.getByRole("region", { name: "Main thread" });
}

// The composer's text box on the home page or the main thread (which comes
// before the aside pane's).
export function messageBox(page: Page): Locator {
	return page.getByRole("textbox", { name: "Message", exact: true }).first();
}

// The composer's form (text box, settings and Send / Stop) on the home page
// or the main thread (which comes before the aside pane's).
export function composer(page: Page): Locator {
	return page
		.locator("form")
		.filter({
			has: page.getByRole("textbox", { name: "Message", exact: true }),
		})
		.first();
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
	item: "Regenerate" | "Regenerate with changes…" = "Regenerate",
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

// Opens the generations of the open conversation in the side panel and returns
// it.
export async function openGenerationsPanel(page: Page): Promise<Locator> {
	await mainThread(page).getByRole("button", { name: "Generations" }).click();
	return page.getByRole("dialog", { name: "Generations", exact: true });
}

// The aside pane: beside the main thread on wide screens, a sheet over it
// otherwise.
export function asidePane(page: Page): Locator {
	return page
		.getByRole("complementary", { name: "Aside" })
		.or(page.getByRole("dialog", { name: "Aside", exact: true }));
}

export function asideMessageBox(page: Page): Locator {
	return asidePane(page).getByRole("textbox", { name: "Message", exact: true });
}

export function asideUserMessages(page: Page): Locator {
	return asidePane(page).getByRole("article", { name: "User message" });
}

export function asideAssistantMessages(page: Page): Locator {
	return asidePane(page).getByRole("article", { name: "Assistant message" });
}

// Types into the aside pane's composer and sends.
export async function sendInAside(page: Page, text: string): Promise<void> {
	await asideMessageBox(page).fill(text);
	await asidePane(page).getByRole("button", { name: "Send" }).click();
}

// The "Ask" button shown next to a selection in a reply.
export function askButton(page: Page): Locator {
	return page
		.getByRole("dialog", { name: "Ask about the selection" })
		.getByRole("button", { name: "Ask" });
}

// The dialog that "Ask" opens, to write the question of a new aside.
export function askDialog(page: Page): Locator {
	return page.getByRole("dialog", { name: "New aside", exact: true });
}

export function askMessageBox(page: Page): Locator {
	return askDialog(page).getByRole("textbox", { name: "Message", exact: true });
}

// The initial text of the dialog for `quote`.
export function asideDraftText(quote: string): string {
	const lines = quote.split("\n").map((line) => `> ${line}`);
	return `${lines.join("\n")}\n\nここについて詳しく説明して`;
}

// Waits for the CSS animations of `locator` and its descendants (such as a
// popover's opening zoom) to finish, so that its box is final.
export async function animationsFinished(locator: Locator): Promise<void> {
	await locator.evaluate(async (element) => {
		await Promise.all(
			element.getAnimations({ subtree: true }).map((a) => a.finished),
		);
	});
}

// Expects a text box to have the focus with the caret at the end.
export async function expectFocusedAtEnd(box: Locator): Promise<void> {
	await expect(box).toBeFocused();
	const caret = await box.evaluate((element) =>
		element instanceof HTMLTextAreaElement
			? {
					start: element.selectionStart,
					end: element.selectionEnd,
					length: element.value.length,
				}
			: null,
	);
	expect(caret).not.toBeNull();
	expect(caret?.start).toBe(caret?.length);
	expect(caret?.end).toBe(caret?.length);
}
