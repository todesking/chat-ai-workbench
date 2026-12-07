import type { Page } from "@playwright/test";
import {
	createConversation,
	regenerate,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	assistantMessages,
	chooseRegenerate,
	composer,
	messageBox,
	send,
	userMessages,
} from "../src/ui.ts";

type Api = Parameters<typeof createConversation>[0];

// A conversation with "Question" and its replies (one per text, oldest
// first), opened on the newest.
async function openConversation(
	page: Page,
	api: Api,
	llm: FakeLlm,
	replies: string[] = ["Answer one"],
) {
	const conversation = await createConversation(api, { title: "Branches" });
	const [first, ...rest] = replies;
	llm.reply(first ?? "Answer one");
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const question = posted.messages.find((m) => m.role === "user");
	if (question === undefined) throw new Error("No user message");
	await waitForConversation(api, conversation.id);
	for (const text of rest) {
		llm.reply(text);
		await regenerate(api, conversation.id, question.id);
		await waitForConversation(api, conversation.id);
	}
	await page.goto(`/c/${conversation.id}`);
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	return conversation;
}

function sentModels(llm: FakeLlm): unknown[] {
	return llm.requestsOf("reply").map((r) => r.body.model);
}

test("switches between siblings made by regenerating and editing", async ({
	page,
	api,
	llm,
}) => {
	await openConversation(page, api, llm);
	const question = userMessages(page).first();
	const reply = assistantMessages(page).first();

	llm.reply("Answer two");
	await chooseRegenerate(page, reply);
	await expect(reply.getByText("Answer two")).toBeVisible();
	await expect(reply.getByText("2/2")).toBeVisible();
	llm.reply("Answer three");
	await chooseRegenerate(page, reply);
	await expect(reply.getByText("Answer three")).toBeVisible();
	await expect(reply.getByText("3/3")).toBeVisible();

	await reply.getByRole("button", { name: "Previous version" }).click();
	await expect(reply.getByText("Answer two")).toBeVisible();
	await expect(reply.getByText("2/3")).toBeVisible();
	await reply.getByRole("button", { name: "Previous version" }).click();
	await expect(reply.getByText("Answer one")).toBeVisible();
	await expect(reply.getByText("1/3")).toBeVisible();
	await expect(
		reply.getByRole("button", { name: "Previous version" }),
	).toBeDisabled();
	await reply.getByRole("button", { name: "Next version" }).click();
	await expect(reply.getByText("Answer two")).toBeVisible();

	// Continues the branch shown.
	llm.reply("Follow-up answer");
	await send(page, "Follow-up on two");
	const followUp = assistantMessages(page).nth(1);
	await expect(followUp.getByText("Follow-up answer")).toBeVisible();
	await expect(followUp).toHaveAttribute("aria-busy", "false");
	const sent = llm.requestsOf("reply").at(-1)?.body.messages;
	expect(JSON.stringify(sent)).toContain("Answer two");
	expect(JSON.stringify(sent)).not.toContain("Answer three");

	await page.reload();
	await expect(reply.getByText("Answer two")).toBeVisible();
	await expect(reply.getByText("2/3")).toBeVisible();
	await expect(userMessages(page).nth(1)).toContainText("Follow-up on two");
	await expect(followUp.getByText("Follow-up answer")).toBeVisible();

	// Editing the question adds a sibling of it.
	llm.reply("Answer to the edit");
	await question.getByRole("button", { name: "Edit" }).click();
	await page
		.getByRole("textbox", { name: "Edit message" })
		.fill("Edited question");
	await question.getByRole("button", { name: "Send" }).click();
	await expect(question.getByText("Edited question")).toBeVisible();
	await expect(question.getByText("2/2")).toBeVisible();
	await expect(reply.getByText("Answer to the edit")).toBeVisible();
	await expect(assistantMessages(page)).toHaveCount(1);
	expect(llm.requestsOf("reply").at(-1)?.lastUserText).toBe("Edited question");

	// Back to the original question, on its newest leaf.
	await question.getByRole("button", { name: "Previous version" }).click();
	await expect(question.getByText("Question", { exact: true })).toBeVisible();
	await expect(question.getByText("1/2")).toBeVisible();
	await expect(followUp.getByText("Follow-up answer")).toBeVisible();
	await page.reload();
	await expect(question.getByText("Question", { exact: true })).toBeVisible();
	await expect(followUp.getByText("Follow-up answer")).toBeVisible();
});

test("focuses the editor when editing starts", async ({ page, api, llm }) => {
	await openConversation(page, api, llm);
	await userMessages(page)
		.first()
		.getByRole("button", { name: "Edit" })
		.click();
	const editor = page.getByRole("textbox", { name: "Edit message" });
	await expect(editor).toBeFocused();
	await expect(editor).toHaveValue("Question");
});

test.describe("copying", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("copies a reply to the clipboard as Markdown", async ({
		page,
		api,
		llm,
	}) => {
		const markdown =
			"# Plan\n\n- **Bold** item\n- `code` item\n\n```js\nconst x = 1;\n```";
		await openConversation(page, api, llm, [markdown]);
		const reply = assistantMessages(page).first();
		await expect(
			reply.getByRole("heading", { name: "Plan", exact: true }),
		).toBeVisible();

		await reply.getByRole("button", { name: "Copy", exact: true }).click();
		await expect(page.getByText("Copied to the clipboard")).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			markdown,
		);
	});
});

test("keeps generating on a branch that is switched away from", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await openConversation(page, api, llm);
	const reply = assistantMessages(page).first();
	const stream = llm.replyStream();
	await chooseRegenerate(page, reply);
	await stream.send("Slow answer,");
	await expect(reply.getByText("Slow answer,")).toBeVisible();
	await expect(reply.getByText("2/2")).toBeVisible();

	await reply.getByRole("button", { name: "Previous version" }).click();
	await expect(reply.getByText("Answer one")).toBeVisible();
	await expect(reply.getByText("1/2")).toBeVisible();
	await expect(
		composer(page).getByRole("button", { name: "Stop" }),
	).toHaveCount(0);
	await stream.send(" finished in the background.");
	await stream.finish();
	await waitForConversation(api, conversation.id);
	await expect(reply.getByText("Answer one")).toBeVisible();

	await reply.getByRole("button", { name: "Next version" }).click();
	await expect(
		reply.getByText("Slow answer, finished in the background."),
	).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expect(reply.getByText("Aborted")).toHaveCount(0);
});

test("regenerates a reply with the model it was sent with", async ({
	page,
	api,
	llm,
}) => {
	llm.models = ["fake-model", "other-model"];
	await openConversation(page, api, llm);

	await composer(page)
		.getByRole("button", { name: "Generation settings" })
		.click();
	const dialog = page.getByRole("dialog", { name: "Generation settings" });
	await dialog.getByLabel("Model", { exact: true }).click();
	await page
		.getByRole("combobox", { name: "Search models" })
		.fill("other-model");
	await page.getByRole("option", { name: "other-model" }).click();
	await dialog.getByRole("button", { name: "Apply" }).click();
	await expect(dialog).toBeHidden();
	await expect(composer(page).getByText("other-model")).toBeVisible();

	llm.reply("Answer from the other model");
	await send(page, "Use the other model");
	const reply = assistantMessages(page).nth(1);
	await expect(reply.getByText("Answer from the other model")).toBeVisible();
	await expect(reply.getByText(/^other-model/)).toBeVisible();

	llm.reply("Regenerated answer");
	await chooseRegenerate(page, reply);
	await expect(reply.getByText("Regenerated answer")).toBeVisible();
	await expect(reply.getByText("2/2")).toBeVisible();
	await expect(reply.getByText(/^other-model/)).toBeVisible();
	expect(sentModels(llm)).toEqual(["fake-model", "other-model", "other-model"]);
});

// A message sent right after a branch switch, before the switch's request
// has reached the server, must not be followed by that request: arriving
// last, it would move the active leaf back to the switched-to reply, so the
// reload would show it without the new messages. The page sends the message
// once the switch has settled.
test("shows a message sent right after switching branches after a reload", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await openConversation(page, api, llm, [
		"Answer one",
		"Answer two",
	]);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText("2/2")).toBeVisible();

	// Hold the switch's PATCH until the message has been sent, and record
	// when the PATCH is answered and the POST is sent.
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(/\/api\/conversations\/[^/?]+$/, async (route) => {
		if (route.request().method() === "PATCH") await held;
		await route.continue();
	});
	const order: string[] = [];
	page.on("request", (request) => {
		if (request.method() === "POST" && request.url().endsWith("/messages")) {
			order.push("POST");
		}
	});
	page.on("response", (response) => {
		if (response.request().method() === "PATCH") order.push("PATCH");
	});
	const switched = page.waitForResponse(
		(response) => response.request().method() === "PATCH",
	);

	await reply.getByRole("button", { name: "Previous version" }).click();
	await expect(reply.getByText("Answer one")).toBeVisible();
	llm.reply("Reply after the switch");
	await send(page, "Sent right after switching");
	// The send waits for the switch, keeping the text until it is posted.
	await expect(messageBox(page)).toHaveValue("Sent right after switching");
	release();
	await switched;
	await expect(userMessages(page).nth(1)).toContainText(
		"Sent right after switching",
	);
	await expect(messageBox(page)).toHaveValue("");
	expect(order).toEqual(["PATCH", "POST"]);
	const saved = await waitForConversation(api, conversation.id);
	const answerOne = saved.messages.find((m) =>
		JSON.stringify(m.content).includes("Answer one"),
	);
	const sent = saved.messages.find((m) =>
		JSON.stringify(m.content).includes("Sent right after switching"),
	);
	expect(sent?.parentId).toBe(answerOne?.id);

	await page.reload();
	await expect(reply.getByText("Answer one")).toBeVisible();
	await expect(userMessages(page).nth(1)).toContainText(
		"Sent right after switching",
	);
	await expect(
		assistantMessages(page).nth(1).getByText("Reply after the switch"),
	).toBeVisible();
});
