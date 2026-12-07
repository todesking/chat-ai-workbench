import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	getConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	assistantMessages,
	composer,
	mainThread,
	messageBox,
	send,
	sidebar,
} from "../src/ui.ts";

function heading(page: Page, name: string) {
	return page.getByRole("heading", { level: 1, name, exact: true });
}

test("stops a streaming reply where it is", async ({ page, llm }) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Count slowly");
	await reply.send("One, two,");
	const message = assistantMessages(page);
	await expect(message.getByText("One, two,")).toBeVisible();

	await composer(page).getByRole("button", { name: "Stop" }).click();
	await expect(message.getByText("Aborted")).toBeVisible();
	await expect(
		composer(page).getByRole("button", { name: "Send" }),
	).toBeVisible();
	// Chunks that the model still sends are dropped.
	await reply.send(" three");

	await page.reload();
	await expect(assistantMessages(page).getByText("Aborted")).toBeVisible();
	await expect(
		assistantMessages(page).getByText("One, two,", { exact: true }),
	).toBeVisible();
	await expect(page.getByText("three")).toHaveCount(0);
});

test("shows the rest of a reply after the page is left and reopened", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Tell me a story");
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	const url = page.url();
	await reply.send("Once upon a time,");
	await expect(page.getByText("Once upon a time,")).toBeVisible();

	// Another page of the app, then back.
	await page.getByRole("link", { name: "New chat" }).click();
	await expect(heading(page, "New chat")).toBeVisible();
	await reply.send(" there was a fox.");
	await page.goBack();
	await expect(
		page.getByText("Once upon a time, there was a fox."),
	).toBeVisible();

	// The app unloaded and opened again. (A new tab would need a second
	// renderer, which the single-process browser of the agent sandbox cannot
	// start.)
	await page.goto("about:blank");
	await reply.send(" The fox ran.");
	await page.goto(url);
	await expect(
		page.getByText("Once upon a time, there was a fox. The fox ran."),
	).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "true");
	await reply.send(" The end.");
	await expect(page.getByText(/The fox ran\. The end\.$/)).toBeVisible();
	await reply.finish();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(
		composer(page).getByRole("button", { name: "Send" }),
	).toBeVisible();
});

test("titles a new conversation in the sidebar and the header", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	const title = llm.titleStream();
	await page.goto("/");
	await send(page, "Plan a trip to Kyoto");
	await reply.send("Visit the temples.");
	// Ends the reply through the stream that the page follows.
	await expect(page.getByText("Visit the temples.")).toBeVisible();
	await reply.finish();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(heading(page, "New conversation")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "New conversation" }),
	).toBeVisible();

	await title.send("Trip to Kyoto");
	await title.finish();
	await expect(heading(page, "Trip to Kyoto")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "Trip to Kyoto" }),
	).toBeVisible();
});

test("titles a new conversation whose reply comes at once", async ({
	page,
	llm,
}) => {
	llm.reply("Right away.");
	const title = llm.titleStream();
	await page.goto("/");
	await send(page, "Answer quickly");
	await expect(assistantMessages(page).getByText("Right away.")).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(heading(page, "New conversation")).toBeVisible();

	await title.send("Quick answer");
	await title.finish();
	await expect(heading(page, "Quick answer")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "Quick answer" }),
	).toBeVisible();
});

test("deletes a conversation and restores it with Undo", async ({
	page,
	api,
}) => {
	await createConversation(api, { title: "Kept conversation" });
	const doomed = await createConversation(api, { title: "Doomed" });
	await page.goto(`/c/${doomed.id}`);
	const list = sidebar(page);
	await expect(list.getByRole("link", { name: "Doomed" })).toBeVisible();

	await list.getByRole("button", { name: "Actions for Doomed" }).click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(list.getByRole("link", { name: "Doomed" })).toHaveCount(0);
	await expect(
		list.getByRole("link", { name: "Kept conversation" }),
	).toBeVisible();

	await page.getByRole("button", { name: "Undo" }).click();
	await expect(list.getByRole("link", { name: "Doomed" })).toBeVisible();
	expect((await getConversation(api, doomed.id)).deletedAt).toBeNull();
});

test("regenerates a title from the conversation menu", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api);
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id, (c) => c.title !== null);
	await page.goto(`/c/${conversation.id}`);
	const list = sidebar(page);
	await expect(heading(page, "Fake title")).toBeVisible();

	llm.title("Better title");
	await list.getByRole("button", { name: "Actions for Fake title" }).click();
	await page.getByRole("menuitem", { name: "Regenerate title" }).click();
	await expect(heading(page, "Better title")).toBeVisible();
	await expect(list.getByRole("link", { name: "Better title" })).toBeVisible();
	await expect(list.getByRole("link", { name: "Fake title" })).toHaveCount(0);

	llm.titleError(400, "The title model refused");
	await list.getByRole("button", { name: "Actions for Better title" }).click();
	await page.getByRole("menuitem", { name: "Regenerate title" }).click();
	await expect(
		page.getByText(/^Failed to regenerate the title: /),
	).toBeVisible();
	await expect(heading(page, "Better title")).toBeVisible();
	expect(llm.requestsOf("title")).toHaveLength(3);
});

test("loads more conversations when the sidebar is scrolled", async ({
	page,
	api,
}) => {
	// One more page than the list's page size of 50.
	const count = 55;
	for (let i = 1; i <= count; i++) {
		await createConversation(api, { title: `Conversation ${i}` });
	}
	await page.goto("/");
	const items = sidebar(page).getByRole("listitem");
	await expect(items).toHaveCount(50);
	await expect(
		sidebar(page).getByRole("link", { name: "Conversation 1", exact: true }),
	).toHaveCount(0);

	await sidebar(page).hover();
	await page.mouse.wheel(0, 10_000);
	await expect(items).toHaveCount(count);
	await expect(
		sidebar(page).getByRole("link", { name: "Conversation 1", exact: true }),
	).toBeVisible();
});

// Resolves once the end marker below the main thread's messages is (or is
// not) in view. The app's own observer of the marker was created before this
// one, so it has been notified by then too.
async function endInView(main: Locator, visible: boolean): Promise<void> {
	await main.evaluate(
		(section, visible) =>
			new Promise<void>((resolve, reject) => {
				const end = [...section.querySelectorAll("article")].at(-1)
					?.parentElement?.lastElementChild;
				if (end == null) {
					reject(new Error("No end marker"));
					return;
				}
				const observer = new IntersectionObserver((entries) => {
					if (entries.some((e) => e.isIntersecting) === visible) {
						observer.disconnect();
						resolve();
					}
				});
				observer.observe(end);
			}),
		visible,
	);
}

function lines(from: number, to: number): string {
	let text = "";
	for (let i = from; i <= to; i++) text += `Line ${i}\n\n`;
	return text;
}

test("follows a streaming reply only while its end is in view", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Write many lines");
	const main = mainThread(page);
	const line = (n: number) => main.getByText(`Line ${n}`, { exact: true });

	await reply.send(lines(1, 20));
	await expect(line(20)).toBeInViewport();
	await reply.send(lines(21, 40));
	await expect(line(40)).toBeInViewport();
	await expect(line(1)).not.toBeInViewport();

	await main.evaluate((section) => {
		section.scrollTop = 0;
	});
	await endInView(main, false);
	await reply.send(lines(41, 60));
	await expect(line(60)).toBeAttached();
	// The scroll happens in the same commit as the new text.
	expect(await main.evaluate((section) => section.scrollTop)).toBe(0);
	await expect(line(60)).not.toBeInViewport();
	await expect(line(1)).toBeInViewport();

	await main.evaluate((section) => {
		section.scrollTop = section.scrollHeight;
	});
	await endInView(main, true);
	await reply.send(lines(61, 80));
	await expect(line(80)).toBeInViewport();
	await reply.finish();
});

test("keeps the reply's last row above the composer while reading it", async ({
	page,
	api,
	llm,
}) => {
	llm.reply(lines(1, 80));
	const conversation = await createConversation(api, { title: "Long" });
	await sendMessage(api, conversation.id, null, "Write many lines");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page);
	await expect(reply.getByText("Line 80", { exact: true })).toBeAttached();

	// Halfway through the reply.
	await reply.getByText("Line 30", { exact: true }).evaluate((element) => {
		element.scrollIntoView({ block: "center" });
	});
	await expect(
		reply.getByText("Line 80", { exact: true }),
	).not.toBeInViewport();
	const model = reply.getByText(/^fake-model/);
	const copy = reply.getByRole("button", { name: "Copy", exact: true });
	await expect(model).toBeInViewport();
	await expect(copy).toBeInViewport();

	const bottom = async (locator: Locator) => {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not rendered");
		return box.y + box.height;
	};
	const top = async (locator: Locator) => {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not rendered");
		return box.y;
	};
	const form = composer(page);
	expect(await bottom(copy)).toBeLessThanOrEqual(await top(form));
	expect(await bottom(model)).toBeLessThanOrEqual(await top(form));

	// A taller composer moves the row up with it.
	const initialTop = await top(form);
	await messageBox(page).fill("one\ntwo\nthree\nfour\nfive\nsix\nseven");
	await expect.poll(() => top(form)).toBeLessThan(initialTop - 50);
	await expect
		.poll(async () => (await bottom(copy)) <= (await top(form)))
		.toBe(true);
	expect(await bottom(model)).toBeLessThanOrEqual(await top(form));
	await expect(copy).toBeInViewport();
});

// Suspected bug from a review: a reply finished so fast that the refetch of
// the conversation (already complete) arrives before its stream does.
// Reproduced: the page drops the stream without its end event, so it never
// polls for the title, and the title saved meanwhile is not shown until the
// conversation is fetched again (it fails at the heading below).
test("polls for the title when the refetch beats the reply's stream", async ({
	page,
	api,
	llm,
}) => {
	// The reply is answered at once; the title is held.
	const title = llm.titleStream();
	let refetched = () => {};
	const conversationRefetched = new Promise<void>((resolve) => {
		refetched = resolve;
	});
	// The conversation page's first fetch is answered once the reply is done,
	// and the reply's stream only after that.
	await page.route(/\/api\/conversations\/[^/?]+$/, async (route) => {
		const request = route.request();
		if (request.method() !== "GET") return route.continue();
		const id = new URL(request.url()).pathname.split("/").at(-1) ?? "";
		await waitForConversation(api, id);
		const response = await route.fetch();
		await route.fulfill({ response });
		refetched();
	});
	await page.route(/\/api\/generations\/[^/]+\/events$/, async (route) => {
		await conversationRefetched;
		await route.continue().catch(() => {});
	});

	await page.goto("/");
	await send(page, "Quick question");
	await expect(assistantMessages(page).getByText("Fake reply")).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await title.send("Quick title");
	await title.finish();
	const id = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	await waitForConversation(api, id, (c) => c.title === "Quick title");
	// Polled every 2 s.
	await expect(heading(page, "Quick title")).toBeVisible({ timeout: 10_000 });
	await expect(
		sidebar(page).getByRole("link", { name: "Quick title" }),
	).toBeVisible();
});
