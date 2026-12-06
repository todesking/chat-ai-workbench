import { createConversation, sendMessage } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";

test("streams a reply in a new conversation and shows it after a reload", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await page.getByRole("textbox", { name: "Message" }).fill("Hello there");
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page).toHaveURL(/\/c\/[^/]+$/);

	const request = await reply.request;
	expect(request.kind).toBe("reply");
	expect(request.lastUserText).toBe("Hello there");
	expect(request.body.model).toBe("fake-model");

	await reply.send("First part.");
	await expect(page.getByText("First part.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
	await reply.send(" Second part.");
	await expect(page.getByText("First part. Second part.")).toBeVisible();
	await reply.finish();
	await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();

	// The finished reply starts a title generation, answered by default.
	await expect.poll(() => llm.requestsOf("title").length).toBe(1);
	await expect(page.getByText("Fake title").first()).toBeVisible();

	await page.reload();
	await expect(page.getByText("First part. Second part.")).toBeVisible();
	await expect(page.getByText("Hello there")).toBeVisible();
	expect(llm.requestsOf("reply")).toHaveLength(1);
});

test("opens a conversation by its URL and shows a failed reply", async ({
	page,
	llm,
	api,
}) => {
	llm.reply("Seeded reply");
	const conversation = await createConversation(api);
	await sendMessage(api, conversation.id, null, "Seeded question");

	await page.goto(`/c/${conversation.id}`);
	await expect(page.getByText("Seeded question")).toBeVisible();
	await expect(page.getByText("Seeded reply")).toBeVisible();

	llm.replyError(400, "The fake model refused");
	await page.getByRole("textbox", { name: "Message" }).fill("Follow-up");
	await page.getByRole("button", { name: "Send" }).click();
	// The provider's raw response, folded below, also holds the message.
	await expect(
		page.getByText("The fake model refused", { exact: true }),
	).toBeVisible();
	await expect
		.poll(() => llm.requestsOf("reply").map((r) => r.lastUserText))
		.toEqual(["Seeded question", "Follow-up"]);
});
