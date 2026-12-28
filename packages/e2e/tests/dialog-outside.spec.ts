import type { Locator, Page } from "@playwright/test";
import { createConversation } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import { PROVIDER } from "../src/server.ts";
import {
	animationsFinished,
	chooseConversationAction,
	modelField,
	modelSearch,
	openComposerSettings,
	sidebar,
} from "../src/ui.ts";

// Presses beside the dialogs, on what covers the page.
async function clickOutside(page: Page): Promise<void> {
	await page.mouse.click(5, 5);
}

type Case = {
	name: string;
	open: (page: Page) => Promise<Locator>;
	// The label and the new value of a text field.
	field: string;
	value: string;
};

const CASES: Case[] = [
	{
		name: "renaming a conversation",
		open: async (page) => {
			await page.goto("/");
			await chooseConversationAction(page, "Ferries", "Rename…");
			return page.getByRole("dialog", { name: "Rename conversation" });
		},
		field: "Title",
		value: "Harbour",
	},
	{
		name: "editing a provider",
		open: async (page) => {
			await page.goto("/settings/providers");
			await page
				.getByRole("listitem", { name: PROVIDER })
				.getByRole("button", { name: "Edit" })
				.click();
			return page.getByRole("dialog", { name: `Edit ${PROVIDER}` });
		},
		field: "Base URL",
		value: "http://localhost:1/changed",
	},
	{
		name: "the generation settings",
		open: async (page) => {
			await page.goto("/");
			return openComposerSettings(page);
		},
		field: "System prompt",
		value: "Answer briefly.",
	},
];

for (const { name, open, field, value } of CASES) {
	test(`the dialog for ${name} keeps its input on a click outside and closes with Escape`, async ({
		page,
		api,
	}) => {
		await createConversation(api, { title: "Ferries" });
		const dialog = await open(page);
		await animationsFinished(dialog);
		const input = dialog.getByLabel(field, { exact: true });

		// Stays open both before and after a change.
		await clickOutside(page);
		await nextFrames(page);
		await input.fill(value);
		await clickOutside(page);
		await nextFrames(page);
		await expect(dialog).toHaveAttribute("data-state", "open");
		await expect(input).toHaveValue(value);

		await page.keyboard.press("Escape");
		await page
			.getByRole("dialog", { name: "Discard unsaved changes?" })
			.getByRole("button", { name: "Discard changes" })
			.click();
		await expect(dialog).toHaveCount(0);
	});
}

test("a click outside closes a list opened in a dialog, and not the dialog", async ({
	page,
}) => {
	await page.goto("/");
	const dialog = await openComposerSettings(page);
	await animationsFinished(dialog);
	const prompt = dialog.getByLabel("System prompt");
	await prompt.fill("Answer briefly.");

	const provider = dialog.getByLabel("Provider", { exact: true });
	const lists: [field: Locator, shown: Locator][] = [
		[provider, page.getByRole("listbox")],
		[modelField(dialog), modelSearch(page)],
	];
	for (const [field, shown] of lists) {
		await field.click();
		await expect(shown).toBeVisible();
		await animationsFinished(page.locator("body"));
		await clickOutside(page);
		await expect(shown).toHaveCount(0);
		await nextFrames(page);
		await expect(dialog).toHaveAttribute("data-state", "open");
		await expect(prompt).toHaveValue("Answer briefly.");
	}
});

test("a click outside closes a confirmation", async ({ page, api }) => {
	const { id } = await createConversation(api, { title: "Ferries" });
	await api.api.conversations[":id"].$delete({ param: { id } });
	await page.goto("/trash");
	await page.getByRole("button", { name: /^Delete permanently/ }).click();
	const dialog = page.getByRole("dialog");
	await animationsFinished(dialog);
	await clickOutside(page);
	await expect(dialog).toHaveCount(0);
	await expect(sidebar(page)).toBeVisible();
	await expect(page.getByText("Ferries")).toBeVisible();
});
