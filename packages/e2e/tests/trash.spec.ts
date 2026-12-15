import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";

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
	await page.goto("/settings/trash");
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
