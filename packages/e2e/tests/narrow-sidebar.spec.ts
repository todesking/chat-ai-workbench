import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	getConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	chooseConversationAction,
	chooseProjectAction,
	closeMenusSlowly,
	composer,
	messageBox,
	projectsSection,
	sidebar,
	userMessages,
} from "../src/ui.ts";

// Opens the sidebar's sheet from the header.
async function openSheet(page: Page): Promise<Locator> {
	await page.getByRole("button", { name: "Open sidebar" }).click();
	const sheet = page.getByRole("dialog", { name: "Sidebar" });
	await expect(sheet).toBeVisible();
	await animationsFinished(sheet);
	return sheet;
}

test.describe("on a narrow screen", () => {
	test.use({ viewport: { width: 600, height: 900 } });

	test("keeps the sheet open when Escape cancels a conversion in its search box", async ({
		page,
	}) => {
		await page.goto("/");
		const sheet = await openSheet(page);
		const search = sheet.getByRole("searchbox", {
			name: "Search conversations",
		});
		await search.click();
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Input.imeSetComposition", {
			text: "nihongo",
			selectionStart: 7,
			selectionEnd: 7,
		});
		await expect(search).toHaveValue("nihongo");
		await search.dispatchEvent("keydown", {
			key: "Escape",
			code: "Escape",
			isComposing: true,
		});
		await animationsFinished(page.locator("body"));
		await expect(sheet).toBeVisible();
		await expect(search).toHaveValue("nihongo");

		await cdp.send("Input.insertText", { text: "Japanese" });
		await page.keyboard.press("Escape");
		await expect(sheet).toBeHidden();
	});

	test("opens the sidebar from the header and closes it on moving to a conversation", async ({
		page,
		api,
		llm,
	}) => {
		llm.reply("Hi there");
		const conversation = await createConversation(api, { title: "Greeting" });
		await sendMessage(api, conversation.id, null, "Hello");
		await waitForConversation(api, conversation.id);

		await page.goto("/");
		const open = page.getByRole("button", { name: "Open sidebar" });
		await expect(open).toBeVisible();
		await expect(sidebar(page)).toHaveCount(0);

		await open.click();
		const sheet = page.getByRole("dialog", { name: "Sidebar" });
		await expect(sheet).toBeVisible();
		await animationsFinished(sheet);
		await sheet.getByRole("link", { name: "Greeting" }).click();

		await expect(page).toHaveURL(new RegExp(`/c/${conversation.id}$`));
		await expect(sheet).toHaveCount(0);
		await expect(userMessages(page).getByText("Hello")).toBeVisible();
		// The header strip stays above the page, and the composer within the view.
		await expect(open).toBeInViewport();
		const box = await composer(page).boundingBox();
		if (box === null) throw new Error("No composer box");
		expect(box.y + box.height).toBeLessThanOrEqual(900);
	});

	test("creates a project from the sidebar's sheet", async ({ page }) => {
		await page.goto("/");
		await openSheet(page);
		await projectsSection(page)
			.getByRole("button", { name: "New project" })
			.click();
		const dialog = page.getByRole("dialog", { name: "New project" });
		const name = dialog.getByRole("textbox", { name: "Name" });
		await name.click();
		await page.keyboard.type("Garden");
		await expect(name).toHaveValue("Garden");
		await dialog.getByRole("button", { name: "Create" }).click();
		await expect(page).toHaveURL(/\/p\/[^/]+$/);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
		// The page can be used once the dialogs are gone.
		await messageBox(page).click();
		await page.keyboard.type("Hello");
		await expect(messageBox(page)).toHaveValue("Hello");
	});

	test("deletes the open project from the sidebar's sheet", async ({
		page,
		api,
	}) => {
		const { id } = await createProject(api, "Garden");
		await page.goto(`/p/${id}`);
		await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
		await openSheet(page);
		await chooseProjectAction(page, "Garden", "Delete…");
		await page
			.getByRole("dialog", { name: 'Delete "Garden"?' })
			.getByRole("button", { name: "Delete project" })
			.click();
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByText(/"Garden" moved to the trash/)).toBeVisible();
		await expect(page.getByRole("dialog")).toHaveCount(0);
		// The page can be used once the dialogs are gone.
		await messageBox(page).click();
		await page.keyboard.type("Hello");
		await expect(messageBox(page)).toHaveValue("Hello");
	});

	test("renames a conversation and moves it to a project from the sidebar's sheet", async ({
		page,
		api,
	}) => {
		const conversation = await createConversation(api, { title: "Roses" });
		await api.api.projects.$post({ json: { name: "Kitchen" } });
		await api.api.projects.$post({ json: { name: "Garden" } });
		await page.goto("/");
		const sheet = await openSheet(page);
		await closeMenusSlowly(page);

		await chooseConversationAction(page, "Roses", "Rename…");
		const rename = page.getByRole("dialog", { name: "Rename conversation" });
		const title = rename.getByRole("textbox", { name: "Title" });
		await expect(title).toBeFocused();
		await page.keyboard.type("Pruning");
		await expect(page.locator("[data-slot=dropdown-menu-content]")).toHaveCount(
			0,
		);
		await nextFrames(page);
		await page.keyboard.type(" roses");
		await expect(title).toHaveValue("Pruning roses");
		await rename.getByRole("button", { name: "Save" }).click();
		await expect(rename).toHaveCount(0);
		await expect(
			sheet.getByRole("link", { name: "Pruning roses", exact: true }),
		).toBeVisible();

		await chooseConversationAction(page, "Pruning roses", "Move to project…");
		const move = page.getByRole("dialog", { name: "Move to project" });
		await move.getByRole("combobox", { name: "Search projects" }).fill("gar");
		await expect(move.getByRole("option")).toHaveCount(1);
		await move.getByRole("option", { name: "Garden" }).click();
		await expect(move).toHaveCount(0);
		const link = sheet.getByRole("link", {
			name: "Pruning roses in project Garden",
		});
		await expect(link).toBeVisible();

		// The sheet still works, and lets go of the page when it closes.
		await link.click();
		await expect(page).toHaveURL(new RegExp(`/c/${conversation.id}$`));
		await expect(sheet).toHaveCount(0);
		await messageBox(page).click();
		await page.keyboard.type("Hello");
		await expect(messageBox(page)).toHaveValue("Hello");
		expect((await getConversation(api, conversation.id)).title).toBe(
			"Pruning roses",
		);
	});

	test("swaps the sheet for the sidebar when the screen gets wide", async ({
		page,
		api,
	}) => {
		const conversation = await createConversation(api, { title: "Resized" });
		await page.setViewportSize({ width: 767, height: 900 });
		await page.goto(`/c/${conversation.id}`);
		const open = page.getByRole("button", { name: "Open sidebar" });
		const box = messageBox(page);
		await box.fill("Unsent");
		await expect(open).toBeVisible();
		await expect(sidebar(page)).toHaveCount(0);
		await openSheet(page);

		await page.setViewportSize({ width: 768, height: 900 });
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(open).toHaveCount(0);
		await expect(sidebar(page)).toBeVisible();
		// Beside the page, not over it, and the page can be used.
		const list = await sidebar(page).boundingBox();
		const form = await composer(page).boundingBox();
		if (list === null || form === null) throw new Error("Not visible");
		expect(list.x + list.width).toBeLessThanOrEqual(form.x);
		await box.click();
		await page.keyboard.press("End");
		await page.keyboard.type(" text");
		await expect(box).toHaveValue("Unsent text");

		await page.setViewportSize({ width: 767, height: 900 });
		await expect(open).toBeVisible();
		await expect(sidebar(page)).toHaveCount(0);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(box).toHaveValue("Unsent text");
	});
});

test("shows the sidebar beside the page on a wide screen", async ({ page }) => {
	await page.goto("/");
	await expect(sidebar(page)).toBeVisible();
	await expect(page.getByRole("button", { name: "Open sidebar" })).toHaveCount(
		0,
	);
});
