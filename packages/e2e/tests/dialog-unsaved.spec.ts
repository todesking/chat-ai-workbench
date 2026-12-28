import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	asidePane,
	chooseConversationAction,
	composer,
	openComposerSettings,
} from "../src/ui.ts";

const NARROW = { width: 390, height: 844 };

function question(page: Page): Locator {
	return page.getByRole("dialog", { name: "Discard unsaved changes?" });
}

async function answer(
	page: Page,
	name: "Keep editing" | "Discard changes",
): Promise<void> {
	await question(page).getByRole("button", { name }).click();
	await expect(question(page)).toHaveCount(0);
}

async function pressComposingEscape(field: Locator): Promise<void> {
	await field.dispatchEvent("keydown", {
		key: "Escape",
		code: "Escape",
		isComposing: true,
	});
}

type Way = {
	way: string;
	close: (page: Page, dialog: Locator) => Promise<void>;
};

const WAYS: Way[] = [
	{
		way: "Cancel",
		close: (_, dialog) =>
			dialog.getByRole("button", { name: "Cancel" }).click(),
	},
	{
		way: "the close button",
		close: (_, dialog) => dialog.getByRole("button", { name: "Close" }).click(),
	},
	{ way: "Escape", close: (page) => page.keyboard.press("Escape") },
];

for (const { way, close } of WAYS) {
	test(`${way} asks about changed settings, and editing goes on in the same field`, async ({
		page,
	}) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		await animationsFinished(dialog);
		const field = dialog.getByLabel("Extra body");
		await field.click();
		await page.keyboard.type("{ }");
		await pressComposingEscape(field);
		await nextFrames(page);
		await expect(question(page)).toHaveCount(0);
		await expect(dialog).toBeVisible();
		const top = (await field.boundingBox())?.y;

		// Escape in the question answers only that.
		const answers = [
			() => answer(page, "Keep editing"),
			() => page.keyboard.press("Escape"),
		];
		for (const keep of answers) {
			await close(page, dialog);
			await expect(question(page)).toBeVisible();
			await animationsFinished(question(page));
			await keep();
			await expect(question(page)).toHaveCount(0);
			await expect(dialog).toHaveAttribute("data-state", "open");
			await expect(field).toBeFocused();
		}
		expect((await field.boundingBox())?.y).toBe(top);
		// The caret is where it was.
		await page.keyboard.type("!");
		await expect(field).toHaveValue("{ }!");

		await close(page, dialog);
		await answer(page, "Discard changes");
		await expect(dialog).toHaveCount(0);
		await expect(
			composer(page).getByRole("button", { name: "Generation settings" }),
		).toBeFocused();
	});
}

test("the browser's back button asks about a dialog of the page", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Atlas");
	await page.goto("/settings/general");
	await page.getByRole("link", { name: "Atlas" }).click();
	await expect(page).toHaveURL(`/p/${id}`);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Project settings" });
	const field = dialog.getByLabel("Name");
	await field.fill("Atlas 2");

	await page.goBack();
	await expect(question(page)).toContainText(
		"Your changes to the project settings have not been saved.",
	);
	await answer(page, "Keep editing");
	await expect(page).toHaveURL(`/p/${id}`);
	await expect(field).toHaveValue("Atlas 2");
	await expect(field).toBeFocused();

	await page.goBack();
	await answer(page, "Discard changes");
	await expect(page).toHaveURL("/settings/general");
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

// The sidebar, and so its dialog, stays when the page changes.
test("the browser's back button asks about a dialog of the sidebar, and closes it", async ({
	page,
	api,
}) => {
	await createConversation(api, { title: "Ferries" });
	await page.goto("/settings/general");
	await page.getByRole("link", { name: "Tools", exact: true }).click();
	await expect(page).toHaveURL("/settings/tools");
	await chooseConversationAction(page, "Ferries", "Rename…");
	const dialog = page.getByRole("dialog", { name: "Rename conversation" });
	const field = dialog.getByLabel("Title");
	await field.fill("Harbour");

	await page.goBack();
	await answer(page, "Keep editing");
	await expect(page).toHaveURL("/settings/tools");
	await expect(field).toHaveValue("Harbour");

	await page.goBack();
	await answer(page, "Discard changes");
	await expect(page).toHaveURL("/settings/general");
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

test.describe("over a sheet", () => {
	test.use({ viewport: NARROW });

	test("keeps the sidebar's sheet and its dialog open", async ({
		page,
		api,
	}) => {
		await createConversation(api, { title: "Ferries" });
		await page.goto("/");
		await page.getByRole("button", { name: "Open sidebar" }).click();
		const sheet = page.getByRole("dialog", { name: "Sidebar" });
		await animationsFinished(sheet);
		await chooseConversationAction(page, "Ferries", "Rename…");
		const dialog = page.getByRole("dialog", { name: "Rename conversation" });
		const field = dialog.getByLabel("Title");
		await field.fill("Harbour");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await answer(page, "Keep editing");
		await expect(field).toBeFocused();
		await expect(field).toHaveValue("Harbour");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await answer(page, "Discard changes");
		await expect(dialog).toHaveCount(0);
		await expect(sheet).toHaveAttribute("data-state", "open");
	});

	test("keeps the aside's sheet and its dialog open", async ({
		page,
		api,
		llm,
	}) => {
		llm.reply("The quoted part.");
		const { id } = await createConversation(api, { title: "Asides" });
		await sendMessage(api, id, null, "Question");
		const { activeLeafId } = await waitForConversation(api, id);
		if (activeLeafId === null) throw new Error("No reply");
		llm.reply("More");
		const reply = postedMessage(
			await sendAside(api, id, activeLeafId, "quoted part", "Tell me more"),
			"assistant",
		);
		await waitForConversation(api, id);
		await page.goto(`/c/${id}?aside=${reply.id}`);
		const sheet = asidePane(page);
		await animationsFinished(sheet);
		await sheet.getByRole("button", { name: "Generation settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Generation settings" });
		const field = dialog.getByLabel("System prompt");
		await field.fill("Answer briefly.");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await answer(page, "Keep editing");
		await expect(field).toBeFocused();
		await expect(field).toHaveValue("Answer briefly.");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await answer(page, "Discard changes");
		await expect(dialog).toHaveCount(0);
		await expect(sheet).toBeVisible();
	});
});
