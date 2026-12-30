import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	assistantMessages,
	chooseConversationAction,
	composer,
	modelField,
	openComposerSettings,
	openGenerationDetails,
} from "../src/ui.ts";

declare global {
	interface Window {
		e2eAnimations?: string[];
	}
}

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

// Records the animations that the elements of `slot` finish and the
// transitions that start on them, until the returned function gives them.
async function recordAnimations(
	page: Page,
	slot: string,
): Promise<() => Promise<string[]>> {
	await page.evaluate((slot) => {
		const log: string[] = [];
		window.e2eAnimations = log;
		const ofSlot = ({ target }: Event) =>
			target instanceof HTMLElement && target.dataset.slot === slot;
		document.addEventListener(
			"animationend",
			(event) => {
				if (!ofSlot(event)) return;
				log.push(`${event.animationName} for ${event.elapsedTime} s`);
			},
			true,
		);
		document.addEventListener(
			"transitionrun",
			(event) => {
				if (ofSlot(event)) log.push(`transition of ${event.propertyName}`);
			},
			true,
		);
	}, slot);
	return () => page.evaluate(() => window.e2eAnimations ?? []);
}

const OPENED_AND_CLOSED = ["enter for 0.1 s", "exit for 0.1 s"];

function layoutWidth(locator: Locator): Promise<number> {
	return locator.evaluate((element: HTMLElement) => element.offsetWidth);
}

test("fits the model list to its field at once while the dialog opens", async ({
	page,
}) => {
	await page.goto("/");
	await expect(
		composer(page).getByRole("button", { name: "Preset", exact: true }),
	).toHaveText("Fake");
	// Holds the dialog at the start of its opening, where it is smaller.
	await page.addStyleTag({
		content:
			"[data-slot=dialog-content] { animation-play-state: paused !important; }",
	});
	const dialog = await openComposerSettings(page);
	const recorded = await recordAnimations(page, "popover-content");
	await modelField(dialog).click();
	const popover = page.locator("[data-slot=popover-content]");
	await animationsFinished(popover);
	const widthBefore = await layoutWidth(popover);

	// Not found by its role, as the list hides it from assistive technology.
	await page.locator("[data-slot=dialog-content]").evaluate((element) => {
		for (const animation of element.getAnimations()) animation.finish();
	});
	await expect.poll(() => layoutWidth(popover)).toBeGreaterThan(widthBefore);
	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);
	expect(await recorded()).toEqual(OPENED_AND_CLOSED);
});

test("fits a menu to the window at once", async ({ page }) => {
	await page.goto("/");
	const recorded = await recordAnimations(page, "dropdown-menu-content");
	await composer(page)
		.getByRole("button", { name: "Preset", exact: true })
		.click();
	const menu = page.getByRole("menu");
	await animationsFinished(menu);
	const maxHeight = () =>
		menu.evaluate((element) => getComputedStyle(element).maxHeight);
	const before = await maxHeight();
	await page.setViewportSize({ width: 1280, height: 500 });
	await expect.poll(maxHeight).not.toBe(before);
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	expect(await recorded()).toEqual(OPENED_AND_CLOSED);
});

test("fits a dialog to the window at once", async ({ page }) => {
	await page.goto("/");
	const recorded = await recordAnimations(page, "dialog-content");
	const dialog = await openComposerSettings(page);
	await animationsFinished(dialog);
	// Below the breakpoint of the dialog's `sm:` width, it leaves 1rem on each
	// side.
	await page.setViewportSize({ width: 600, height: 800 });
	await expect.poll(() => layoutWidth(dialog)).toBe(568);
	expect(await recorded()).toEqual(["enter for 0.1 s"]);
});
