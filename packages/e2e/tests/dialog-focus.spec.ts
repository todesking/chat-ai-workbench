import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	assistantMessages,
	chooseConversationAction,
	composer,
	conversationActions,
	sidebar,
} from "../src/ui.ts";

const WIDE = { width: 1280, height: 900 };
const NARROW = { width: 390, height: 844 };

type Case = {
	// The dialog's name.
	name: string;
	size?: { width: number; height: number };
	// The button that gets the focus back.
	opener: (page: Page) => Locator;
	// The menu item of the button that opens it, if not the button itself.
	item?: string;
	// The key that goes to the item in the open menu; End by default.
	itemKey?: string;
	// It has input, so a click outside leaves it open.
	form?: boolean;
};

const CASES: Case[] = [
	{
		name: "Generation details",
		opener: (page) =>
			assistantMessages(page).getByRole("button", {
				name: "Generation details",
			}),
	},
	{
		name: "Generation settings",
		opener: (page) =>
			composer(page).getByRole("button", { name: "Generation settings" }),
		form: true,
	},
	{
		name: "Changes from",
		opener: (page) =>
			composer(page).getByRole("button", { name: "View diff from the preset" }),
	},
	{
		name: "Regenerate with changes",
		opener: (page) =>
			assistantMessages(page).getByRole("button", { name: "Regenerate" }),
		item: "Regenerate with changes…",
		form: true,
	},
	{
		name: "Rename conversation",
		opener: conversationActions,
		item: "Rename…",
		itemKey: "Home",
		form: true,
	},
	{
		name: "Move to project",
		size: NARROW,
		opener: conversationActions,
		item: "Move to project…",
		itemKey: "m",
	},
	{
		name: "Table of contents",
		size: NARROW,
		opener: (page) => page.getByRole("button", { name: "Table of contents" }),
	},
];

test.describe("closing a dialog", () => {
	test.beforeEach(async ({ page, api, llm }) => {
		const { id } = await createConversation(api, { title: "Focus" });
		llm.reply("## First part\n\nAnswer");
		// Changed from the preset, for the composer to offer the diff.
		await sendMessage(api, id, null, "Question", {
			params: { temperature: 0.3 },
		});
		await waitForConversation(api, id);
		await page.goto(`/c/${id}`);
		await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	});

	for (const {
		name,
		size = WIDE,
		opener,
		item,
		itemKey = "End",
		form,
	} of CASES) {
		test(`gives the focus back to the button of "${name}"`, async ({
			page,
		}) => {
			await page.setViewportSize(size);
			const button = opener(page);
			const dialog = page.getByRole("dialog", { name });
			const tooltips = page.locator("[data-slot=tooltip-content]");
			const openWithMouse = async () => {
				await button.click();
				if (item !== undefined) {
					await page.getByRole("menuitem", { name: item, exact: true }).click();
				}
				await expect(dialog).toBeVisible();
				await animationsFinished(dialog);
			};

			await openWithMouse();
			await dialog.getByRole("button", { name: "Close" }).first().click();
			await expect(dialog).toHaveCount(0);
			await expect(button).toBeFocused();
			await page.mouse.move(1, 1);
			await nextFrames(page);
			await expect(tooltips).toHaveCount(0);

			if (!form) {
				await openWithMouse();
				await page.mouse.click(1, 1);
				await expect(dialog).toHaveCount(0);
				await expect(button).toBeFocused();
				await nextFrames(page);
				await expect(tooltips).toHaveCount(0);
			}

			await openWithMouse();
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			await expect(button).toBeFocused();

			await page.keyboard.press("Enter");
			if (item !== undefined) {
				const entry = page.getByRole("menuitem", { name: item, exact: true });
				await expect(entry).toBeVisible();
				await page.keyboard.press(itemKey);
				await expect(entry).toBeFocused();
				await page.keyboard.press("Enter");
			}
			await expect(dialog).toBeVisible();
			// The button's closing tooltip takes an Escape until the dialog has
			// rendered again.
			await nextFrames(page);
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			await expect(button).toBeFocused();
		});
	}

	test("gives the focus back to the menu button of a conversation in the sidebar", async ({
		page,
	}) => {
		await chooseConversationAction(page, "Focus", "Rename…");
		const dialog = page.getByRole("dialog", { name: "Rename conversation" });
		await expect(dialog.getByRole("textbox")).toBeFocused();
		// Until it has closed, the menu would give the focus back itself.
		await expect(page.locator("[data-slot=dropdown-menu-content]")).toHaveCount(
			0,
		);
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(
			sidebar(page).getByRole("button", { name: "Actions for Focus" }),
		).toBeFocused();
	});

	test("does not go back to the button after a jump from the table of contents", async ({
		page,
	}) => {
		await page.setViewportSize(NARROW);
		const button = page.getByRole("button", { name: "Table of contents" });
		const dialog = page.getByRole("dialog", { name: "Table of contents" });
		await button.click();
		const entry = dialog.getByRole("button", { name: "First part" });
		await entry.focus();
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await nextFrames(page);
		await expect(button).not.toBeFocused();
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveCount(0);

		// Only the jump does that.
		await button.click();
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(button).toBeFocused();
	});
});
