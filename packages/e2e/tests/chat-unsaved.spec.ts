import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	importConversation,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { dragSelect } from "../src/selection.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asideDraftText,
	asideMessageBox,
	asidePane,
	asideUserMessages,
	askButton,
	assistantMessages,
	mainThread,
	userMessages,
} from "../src/ui.ts";

const WIDE = { width: 1280, height: 900 };
const NARROW = { width: 600, height: 900 };

test.use({ viewport: WIDE });

// "Question" and "Follow-up" with their replies, and an aside about each
// reply. It is opened from the settings, so that there is a page to go back to.
async function openConversation(page: Page, api: ApiClient) {
	const aside = (key: string, parentKey: string, quote: string) => [
		{
			key,
			parentKey,
			role: "user" as const,
			content: `About ${key}`,
			aside: { quote },
		},
		{ key: `${key}-reply`, role: "assistant" as const, content: `On ${key}` },
	];
	const { conversationId } = await importConversation(api, {
		title: "Ferries",
		activeLeafKey: "second",
		messages: [
			{ key: "question", role: "user", content: "Question" },
			{
				key: "first",
				role: "assistant",
				content: "The first answer, in short.",
			},
			{ key: "follow-up", role: "user", content: "Follow-up" },
			{
				key: "second",
				role: "assistant",
				content: "The second answer, at length.",
			},
			...aside("ships", "first", "first"),
			...aside("tides", "second", "second"),
		],
	});
	await page.goto("/settings/general");
	await page.getByRole("link", { name: "Ferries" }).click();
	await expect(assistantMessages(page)).toHaveCount(2);
	return conversationId;
}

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

async function edit(message: Locator, text: string): Promise<Locator> {
	await message.getByRole("button", { name: "Edit" }).click();
	const editor = message.getByRole("textbox", { name: "Edit message" });
	await editor.fill(text);
	return editor;
}

async function showAside(page: Page, reply: number, text: string) {
	await assistantMessages(page)
		.nth(reply)
		.getByRole("button", { name: "1 aside" })
		.click();
	await page.getByRole("menuitem").click();
	await expect(asideUserMessages(page)).toContainText(text);
}

async function ask(page: Page, reply: number, from: string, to: string) {
	await dragSelect(page, assistantMessages(page).nth(reply), from, to);
	await askButton(page).click();
}

const closeAside = (page: Page) =>
	asidePane(page).getByRole("button", { name: "Close aside" }).click();

test("the browser's back button asks about an edited message", async ({
	page,
	api,
}) => {
	const id = await openConversation(page, api);
	const editor = await edit(userMessages(page).nth(1), "Changed");

	await page.goBack();
	await expect(question(page)).toContainText(
		"Your changes to the edited message have not been saved.",
	);
	await answer(page, "Keep editing");
	await expect(page).toHaveURL(`/c/${id}`);
	await expect(editor).toHaveValue("Changed");
	await expect(editor).toBeFocused();

	// The URL alone changes, and the edit stays.
	await showAside(page, 0, "About ships");
	await page.goBack();
	await expect(asidePane(page)).toHaveCount(0);
	await expect(question(page)).toHaveCount(0);
	await expect(editor).toHaveValue("Changed");

	await page.goBack();
	await answer(page, "Discard changes");
	await expect(page).toHaveURL("/settings/general");
	await page.goForward();
	await expect(userMessages(page)).toHaveCount(2);
	await expect(page.getByRole("textbox", { name: "Edit message" })).toHaveCount(
		0,
	);
});

test("the browser asks before it closes the page of an edited message", async ({
	page,
	api,
}) => {
	await openConversation(page, api);
	const editor = await edit(userMessages(page).nth(1), "Changed");
	const asked = page.waitForEvent("dialog");
	// It never settles once the user stays.
	void page.evaluate(() => location.reload()).catch(() => {});
	const dialog = await asked;
	expect(dialog.type()).toBe("beforeunload");
	await dialog.dismiss();
	await expect(editor).toHaveValue("Changed");
});

test("the browser's history keeps an edit in an aside while another is shown, and asks before it closes the pane", async ({
	page,
	api,
}) => {
	const id = await openConversation(page, api);
	await showAside(page, 0, "About ships");
	await showAside(page, 1, "About tides");
	await page.goBack();
	await expect(asideUserMessages(page)).toContainText("About ships");
	const shipsUrl = page.url();
	const editor = await edit(asideUserMessages(page), "Changed");

	await page.goForward();
	await expect(asideUserMessages(page)).toContainText("About tides");
	await expect(question(page)).toHaveCount(0);
	await page.goBack();
	await expect(editor).toHaveValue("Changed");
	await expect(question(page)).toHaveCount(0);

	await page.goBack();
	await expect(question(page)).toContainText(
		"Your changes to the edited message in the aside have not been saved.",
	);
	await answer(page, "Keep editing");
	await expect(page).toHaveURL(shipsUrl);
	await expect(editor).toHaveValue("Changed");
	await expect(editor).toBeFocused();

	await page.goBack();
	await answer(page, "Discard changes");
	await expect(page).toHaveURL(`/c/${id}`);
	await expect(asidePane(page)).toHaveCount(0);

	await page.goForward();
	await expect(asideUserMessages(page)).toContainText("About ships");
	await expect(editor).toHaveCount(0);
});

test("the browser's history replaces a new aside with the one of the URL, and asks first", async ({
	page,
	api,
}) => {
	const id = await openConversation(page, api);
	await showAside(page, 0, "About ships");
	const shipsUrl = page.url();
	await showAside(page, 1, "About tides");
	await ask(page, 0, "in", "short.");
	await expect(asideMessageBox(page)).toHaveValue(asideDraftText("in short."));
	await expect(page).toHaveURL(`/c/${id}`);
	await asideMessageBox(page).fill("What is this?");

	await page.goBack();
	await expect(question(page)).toContainText(
		"Your changes to the new aside have not been saved.",
	);
	await answer(page, "Keep editing");
	await expect(page).toHaveURL(`/c/${id}`);
	await expect(asideMessageBox(page)).toHaveValue("What is this?");
	await expect(asideMessageBox(page)).toBeFocused();

	await page.goBack();
	await answer(page, "Discard changes");
	await expect(page).toHaveURL(shipsUrl);
	await expect(asideUserMessages(page)).toContainText("About ships");
	await expect(asideMessageBox(page)).toHaveValue("");

	// What was discarded does not come back.
	await page.goForward();
	await expect(page).toHaveURL(`/c/${id}`);
	await expect(asidePane(page)).toHaveCount(0);

	// Unchanged, it is replaced at once.
	await ask(page, 0, "in", "short.");
	await expect(asideMessageBox(page)).toHaveValue(asideDraftText("in short."));
	await page.goBack();
	await expect(asideUserMessages(page)).toContainText("About ships");
	await expect(asideMessageBox(page)).toHaveValue("");
	await expect(question(page)).toHaveCount(0);
});

test("the browser's history keeps a new aside while the URL has none, and asks before it leaves the page", async ({
	page,
	api,
}) => {
	const id = await openConversation(page, api);
	await showAside(page, 0, "About ships");
	await closeAside(page);
	await expect(asidePane(page)).toHaveCount(0);
	await page.goBack();
	await expect(asideUserMessages(page)).toContainText("About ships");
	// Takes the place of the aside in the history, between two entries without.
	await ask(page, 0, "in", "short.");
	await expect(page).toHaveURL(`/c/${id}`);
	await asideMessageBox(page).fill("What is this?");

	for (const move of [() => page.goForward(), () => page.goBack()]) {
		await move();
		await expect(page).toHaveURL(`/c/${id}`);
		await expect(question(page)).toHaveCount(0);
		await expect(asideMessageBox(page)).toHaveValue("What is this?");
	}
	await page.goBack();
	await expect(page).toHaveURL(`/c/${id}`);
	await expect(question(page)).toHaveCount(0);
	await expect(asideMessageBox(page)).toHaveValue("What is this?");

	await page.goBack();
	await expect(question(page)).toContainText(
		"Your changes to the new aside have not been saved.",
	);
	await answer(page, "Keep editing");
	await expect(page).toHaveURL(`/c/${id}`);
	await expect(asideMessageBox(page)).toHaveValue("What is this?");
	await page.goBack();
	await answer(page, "Discard changes");
	await expect(page).toHaveURL("/settings/general");
});

test("a new aside takes the focus after the last one was discarded for it", async ({
	page,
	api,
}) => {
	await openConversation(page, api);
	await ask(page, 0, "in", "short.");
	const box = asideMessageBox(page);
	await expect(box).toBeFocused();
	await page.keyboard.type("!");
	const changed = `${asideDraftText("in short.")}!`;
	await expect(box).toHaveValue(changed);

	await ask(page, 1, "at", "length.");
	await answer(page, "Keep editing");
	await expect(box).toHaveValue(changed);

	await ask(page, 1, "at", "length.");
	await answer(page, "Discard changes");
	await expect(box).toHaveValue(asideDraftText("at length."));
	await expect(box).toBeFocused();
	await page.keyboard.type("?");
	await expect(box).toHaveValue(`${asideDraftText("at length.")}?`);

	// Unchanged, the last one is replaced at once.
	await page.keyboard.press("Backspace");
	await ask(page, 0, "in", "short.");
	await expect(box).toHaveValue(asideDraftText("in short."));
	await expect(box).toBeFocused();
	await expect(question(page)).toHaveCount(0);
});

test("another message's editor takes the focus after an edit was discarded for it", async ({
	page,
	api,
}) => {
	await openConversation(page, api);
	await edit(userMessages(page).nth(1), "Changed");
	await userMessages(page)
		.first()
		.getByRole("button", { name: "Edit" })
		.click();
	await answer(page, "Discard changes");
	const editor = page.getByRole("textbox", { name: "Edit message" });
	await expect(editor).toHaveCount(1);
	await expect(editor).toHaveValue("Question");
	await expect(editor).toBeFocused();
});

// The edit on the main thread is unsaved all the while, so that navigations
// are watched.
test("sending a new aside or an edit in it does not ask", async ({
	page,
	api,
	llm,
}) => {
	const id = await openConversation(page, api);
	const editor = await edit(userMessages(page).nth(1), "Changed");
	await ask(page, 0, "in", "short.");
	await asideMessageBox(page).fill("What is this?");
	llm.reply("A new aside's answer");
	await asidePane(page).getByRole("button", { name: "Send" }).click();
	await expect(asideAssistantMessages(page)).toContainText(
		"A new aside's answer",
	);
	await expect(page).toHaveURL(/[?&]aside=/);
	await expect(question(page)).toHaveCount(0);
	await waitForConversation(api, id);
	await expect(asideAssistantMessages(page)).toHaveAttribute(
		"aria-busy",
		"false",
	);

	const before = page.url();
	await edit(asideUserMessages(page), "What is that?");
	llm.reply("Another answer");
	await asideUserMessages(page).getByRole("button", { name: "Send" }).click();
	await expect(asideAssistantMessages(page)).toContainText("Another answer");
	await expect(page).not.toHaveURL(before);
	await expect(
		asidePane(page).getByRole("textbox", { name: "Edit message" }),
	).toHaveCount(0);
	await expect(question(page)).toHaveCount(0);
	await expect(editor).toHaveValue("Changed");

	await closeAside(page);
	await expect(asidePane(page)).toHaveCount(0);
	await expect(question(page)).toHaveCount(0);
});

test("sending an edit on the main thread closes it without asking", async ({
	page,
	api,
	llm,
}) => {
	await openConversation(page, api);
	await edit(userMessages(page).nth(1), "Changed");
	llm.reply("Answer to the edit");
	await userMessages(page).nth(1).getByRole("button", { name: "Send" }).click();
	await expect(assistantMessages(page).nth(1)).toContainText(
		"Answer to the edit",
	);
	await expect(userMessages(page).nth(1)).toContainText("Changed");
	await expect(
		mainThread(page).getByRole("textbox", { name: "Edit message" }),
	).toHaveCount(0);
	await expect(question(page)).toHaveCount(0);
	await page.goBack();
	await expect(page).toHaveURL("/settings/general");
});

for (const [from, first, second] of [
	["wide", WIDE, NARROW],
	["narrow", NARROW, WIDE],
] as const) {
	test(`closing the pane asks about an edit in it after the width changed from ${from}`, async ({
		page,
		api,
	}) => {
		await openConversation(page, api);
		await page.setViewportSize(first);
		await showAside(page, 0, "About ships");
		await animationsFinished(asidePane(page));
		const editor = await edit(asideUserMessages(page), "Changed");
		await page.setViewportSize(second);
		await expect(
			page.getByRole(second === WIDE ? "complementary" : "dialog", {
				name: "Aside",
				exact: true,
			}),
		).toBeVisible();
		await animationsFinished(asidePane(page));

		await closeAside(page);
		await answer(page, "Keep editing");
		await expect(asidePane(page)).toBeVisible();
		await expect(editor).toHaveValue("Changed");
		await closeAside(page);
		await answer(page, "Discard changes");
		await expect(asidePane(page)).toHaveCount(0);
	});
}
