import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { expectAtEnd, offsetInThread } from "../src/thread-scroll.ts";
import {
	assistantMessages,
	composer,
	mainThread,
	messageBox,
	userMessages,
} from "../src/ui.ts";

// An iPad held sideways, and what its keyboard leaves visible.
const WINDOW = { width: 1180, height: 746 };
const ABOVE_KEYBOARD = 340;

test.use({ viewport: WINDOW, hasTouch: true });

// Has the page see the visual viewport as a soft keyboard leaves it, which the
// browser has none of.
async function setVisible(
	page: Page,
	{ height, offsetTop = 0 }: { height: number; offsetTop?: number },
) {
	await page.evaluate(
		async (values) => {
			const viewport = window.visualViewport;
			if (viewport === null) throw new Error("No visual viewport");
			for (const [name, value] of Object.entries(values)) {
				Object.defineProperty(viewport, name, { value, configurable: true });
			}
			viewport.dispatchEvent(new Event("resize"));
			viewport.dispatchEvent(new Event("scroll"));
			await new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			);
		},
		{ height, offsetTop },
	);
}

async function box(locator: Locator) {
	const found = await locator.boundingBox();
	if (found === null) throw new Error("Not visible");
	return { top: found.y, bottom: found.y + found.height };
}

async function expectWithin(locator: Locator, top: number, bottom: number) {
	const found = await box(locator);
	expect(found.top).toBeGreaterThanOrEqual(top);
	expect(found.bottom).toBeLessThanOrEqual(bottom);
}

async function openLongConversation(
	page: Page,
	api: Parameters<typeof createConversation>[0],
	llm: { reply(text: string): void },
) {
	const conversation = await createConversation(api, { title: "Ferries" });
	const paragraph = "A line of the timetable, with some more words. ".repeat(
		12,
	);
	let parent: string | null = null;
	for (const question of ["First", "Second", "Third"]) {
		llm.reply(Array.from({ length: 8 }, () => paragraph).join("\n\n"));
		await sendMessage(api, conversation.id, parent, `${question} question`);
		const { activeLeafId } = await waitForConversation(api, conversation.id);
		parent = activeLeafId;
	}
	await page.goto(`/c/${conversation.id}`);
	await expect(assistantMessages(page)).toHaveCount(3);
}

for (const name of ["home", "project"] as const) {
	test(`keeps the composer of the ${name} page above a soft keyboard`, async ({
		page,
		api,
	}) => {
		await page.goto(
			name === "home" ? "/" : `/p/${(await createProject(api, "Ferries")).id}`,
		);
		const form = composer(page);
		await messageBox(page).tap();
		const before = await box(form);

		await setVisible(page, { height: ABOVE_KEYBOARD });
		await expectWithin(form, 0, ABOVE_KEYBOARD);
		if (name === "home") {
			const heading = await box(
				page.getByRole("heading", { name: "New chat" }),
			);
			const below = ABOVE_KEYBOARD - (await box(form)).bottom;
			expect(Math.abs(heading.top - below)).toBeLessThanOrEqual(1);
		}

		await setVisible(page, { height: ABOVE_KEYBOARD, offsetTop: 200 });
		await expectWithin(form, 200, 200 + ABOVE_KEYBOARD);

		// Closed, with the visual viewport left out of place.
		await messageBox(page).blur();
		await setVisible(page, { height: WINDOW.height - 24, offsetTop: 24 });
		expect(await box(form)).toEqual(before);
	});
}

test("keeps a thread in place above a soft keyboard", async ({
	page,
	api,
	llm,
}) => {
	await openLongConversation(page, api, llm);
	const main = mainThread(page);
	const second = userMessages(page).nth(1);
	const form = composer(page);

	for (const where of ["in the middle", "at the end"]) {
		await test.step(where, async () => {
			await main.evaluate((element, middle) => {
				element.scrollTop = middle
					? element.scrollHeight / 2
					: element.scrollHeight;
			}, where === "in the middle");
			const offset = await offsetInThread(page, second);
			const before = await box(form);

			await messageBox(page).tap();
			await setVisible(page, { height: ABOVE_KEYBOARD });
			await expectWithin(form, 0, ABOVE_KEYBOARD);
			expect((await box(form)).bottom).toBeGreaterThan(ABOVE_KEYBOARD - 40);
			expect(await offsetInThread(page, second)).toBeCloseTo(offset, 0);
			await setVisible(page, { height: ABOVE_KEYBOARD, offsetTop: 150 });
			await expectWithin(form, 150, 150 + ABOVE_KEYBOARD);
			expect(await offsetInThread(page, second)).toBeCloseTo(offset, 0);

			await messageBox(page).blur();
			await setVisible(page, { height: WINDOW.height });
			expect(await offsetInThread(page, second)).toBeCloseTo(offset, 0);
			expect(await box(form)).toEqual(before);
		});
	}

	await test.step("sending", async () => {
		await messageBox(page).tap();
		await setVisible(page, { height: ABOVE_KEYBOARD });
		llm.reply("The last ferry leaves at nine.");
		await messageBox(page).fill("Fourth question");
		await form.getByRole("button", { name: "Send" }).tap();
		await expect(assistantMessages(page)).toHaveCount(4);
		await expect(assistantMessages(page).last()).toHaveAttribute(
			"aria-busy",
			"false",
		);
		await expectAtEnd(main);
	});
});

test("shows the message being edited above a soft keyboard", async ({
	page,
	api,
	llm,
}) => {
	await openLongConversation(page, api, llm);
	const second = userMessages(page).nth(1);
	// Low in the thread, where the keyboard would cover it.
	await second.evaluate((element) =>
		element.scrollIntoView({ block: "center" }),
	);
	await second.getByRole("button", { name: "Edit" }).tap();
	const editor = page.getByRole("textbox", { name: "Edit message" });
	await expect(editor).toBeFocused();
	const send = page.locator("form", { has: editor }).getByRole("button", {
		name: "Send",
	});

	await setVisible(page, { height: ABOVE_KEYBOARD, offsetTop: 200 });
	const header = await box(mainThread(page).locator("header").first());
	await expectWithin(editor, header.bottom, 200 + ABOVE_KEYBOARD);
	await expectWithin(send, header.bottom, (await box(composer(page))).top);
});
