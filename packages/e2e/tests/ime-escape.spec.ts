import { createConversation } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { blurOnEscape, cancelConversion } from "../src/ime.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	assistantMessages,
	messageBox,
	openComposerSettings,
	send,
} from "../src/ui.ts";

test.beforeEach(({ page }) => blurOnEscape(page));

for (const place of ["the home page", "a conversation"]) {
	test(`cancelling a conversion keeps the focus in the text box of ${place}`, async ({
		page,
		api,
	}) => {
		const conversation = await createConversation(api, { title: "Trip" });
		await page.goto(place === "the home page" ? "/" : `/c/${conversation.id}`);
		const box = messageBox(page);
		await box.fill("Go to ");
		await cancelConversion(page, box);
		await nextFrames(page);
		await expect(box).toBeFocused();
		await expect(box).toHaveValue("Go to ");
		await page.keyboard.type("Kyoto");
		await expect(box).toHaveValue("Go to Kyoto");

		// Without a conversion, the browser gets the key.
		await page.keyboard.press("Escape");
		await expect(box).not.toBeFocused();
		await expect(box).toHaveValue("Go to Kyoto");
	});
}

test("cancelling a conversion while generating keeps the focus and the reply going", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Trip" });
	await page.goto(`/c/${conversation.id}`);
	const stream = llm.replyStream();
	await send(page, "Where to?");
	await stream.send("One,");
	const reply = assistantMessages(page);
	await expect(reply.getByText("One,")).toBeVisible();

	const box = messageBox(page);
	await box.fill("Go to ");
	await cancelConversion(page, box);
	await nextFrames(page);
	await expect(box).toBeFocused();
	await expect(box).toHaveValue("Go to ");
	await page.keyboard.type("Kyoto");
	await expect(box).toHaveValue("Go to Kyoto");
	await stream.send(" two");
	await expect(reply.getByText("One, two")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "true");

	await page.keyboard.press("Escape");
	await expect(reply.getByText("Aborted")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expect(box).not.toBeFocused();
});

test("cancelling a conversion in a dialog keeps the dialog and the focus", async ({
	page,
}) => {
	await page.goto("/");
	const dialog = await openComposerSettings(page);
	await animationsFinished(dialog);
	const field = dialog.getByLabel("System prompt");
	await field.click();
	await cancelConversion(page, field);
	await nextFrames(page);
	await expect(dialog).toHaveAttribute("data-state", "open");
	await expect(field).toBeFocused();
	await expect(field).toHaveValue("");

	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
});
