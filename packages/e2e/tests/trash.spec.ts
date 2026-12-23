import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { sidebar, trashConversations } from "../src/ui.ts";

test("lists deleted conversations among many others and restores one", async ({
	page,
	api,
}) => {
	const remove = (id: string) =>
		api.api.conversations[":id"].$delete({ param: { id } });
	await remove((await createConversation(api, { title: "Gone first" })).id);
	await remove((await createConversation(api, { title: "Gone next" })).id);
	// More than a page of conversations that are newer and not deleted.
	for (let i = 1; i <= 55; i++) {
		await createConversation(api, { title: `Conversation ${i}` });
	}

	await page.goto("/trash");
	const items = trashConversations(page).getByRole("listitem");
	await expect(items).toHaveCount(2);
	await expect(items.first()).toHaveAccessibleName("Gone next");
	await items
		.filter({ hasText: "Gone first" })
		.getByRole("button", { name: "Restore" })
		.click();
	await expect(items).toHaveCount(1);
	await expect(items).toHaveAccessibleName("Gone next");

	// Back in the list, below the newer ones.
	const link = sidebar(page).getByRole("link", { name: "Gone first" });
	await sidebar(page).hover();
	await page.mouse.wheel(0, 10_000);
	await expect(link).toBeVisible();
	await link.click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Gone first" }),
	).toBeVisible();
});

test("deletes a conversation in the trash permanently", async ({
	page,
	api,
	llm,
}) => {
	const kept = await createConversation(api, { title: "Kept chat" });
	await api.api.conversations[":id"].$delete({ param: { id: kept.id } });
	const conversation = await createConversation(api, {
		title: "Zanzibar trip",
	});
	llm.reply("Take the ferry from Dar es Salaam.");
	await sendMessage(api, conversation.id, null, "How do I reach Zanzibar?");
	await waitForConversation(api, conversation.id);

	await page.goto("/search?q=zanzibar");
	const results = page.getByRole("list", { name: "Search results" });
	await expect(
		results.getByRole("link", { name: "Zanzibar trip" }),
	).toBeVisible();

	await api.api.conversations[":id"].$delete({
		param: { id: conversation.id },
	});
	await page.goto("/trash");
	const trash = page.getByRole("list", { name: "Deleted conversations" });
	const item = trash.getByRole("listitem", { name: "Zanzibar trip" });
	await item.getByRole("button", { name: "Delete permanently" }).click();

	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Zanzibar trip");
	await expect(dialog).toContainText("cannot be undone");
	await dialog.getByRole("button", { name: "Delete permanently" }).click();

	await expect(dialog).toBeHidden();
	await expect(
		page.getByText("Conversation deleted permanently"),
	).toBeVisible();
	await expect(item).toHaveCount(0);
	await expect(
		trash.getByRole("listitem", { name: "Kept chat" }),
	).toBeVisible();

	const restore = await api.api.conversations[":id"].restore.$post({
		param: { id: conversation.id },
	});
	expect(restore.status).toBe(404);

	await page.goto("/search?q=zanzibar");
	await expect(page.getByText("No conversations match.")).toBeVisible();
});
