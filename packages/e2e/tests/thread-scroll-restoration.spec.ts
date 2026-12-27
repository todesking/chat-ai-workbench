import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import {
	distanceFromEnd,
	expectAtEnd,
	expectBelowHeader,
	offsetInThread,
	settledScrollTop,
	wheel,
} from "../src/thread-scroll.ts";
import {
	asideAssistantMessages,
	asidePane,
	assistantMessages,
	mainThread,
	send,
	sidebar,
} from "../src/ui.ts";

// A reply with paragraphs and a code block, whose highlighting arrives after
// the text is shown.
function longReply(n: number): string {
	const paragraphs = Array.from(
		{ length: 6 },
		(_, i) =>
			`Answer ${n}, paragraph ${i + 1}, ${"with enough words to wrap over a few lines of the thread ".repeat(3)}`,
	);
	const code = Array.from(
		{ length: 8 },
		(_, i) => `const value_${n}_${i} = compute(${i});`,
	).join("\n");
	return `${paragraphs.join("\n\n")}\n\n\`\`\`ts\n${code}\n\`\`\``;
}

// Like `longReply`, with math in the text and in blocks.
function mathReply(n: number): string {
	const formula = "$$\n\\sum_{k=1}^{n} \\frac{x_k^2}{1 + \\sqrt{y_k}}\n$$";
	return `Where $$a_${n}^2 + b_${n}^2 = c_${n}^2$$ holds:\n\n${formula}\n\n${longReply(n)}\n\n${formula}`;
}

// A conversation of `count` questions with long answers; returns its id and
// its messages' ids in order.
async function seedConversation(
	api: ApiClient,
	llm: FakeLlm,
	title: string,
	count: number,
	replyText = longReply,
): Promise<{ id: string; messageIds: string[] }> {
	const conversation = await createConversation(api, { title });
	const messageIds: string[] = [];
	let parentId: string | null = null;
	for (let n = 1; n <= count; n++) {
		llm.reply(replyText(n));
		const posted = await sendMessage(
			api,
			conversation.id,
			parentId,
			`Question ${n}`,
		);
		const reply = postedMessage(posted, "assistant");
		messageIds.push(postedMessage(posted, "user").id, reply.id);
		parentId = reply.id;
		await waitForConversation(api, conversation.id);
	}
	return { id: conversation.id, messageIds };
}

function message(page: Page, id: string | undefined): Locator {
	if (id === undefined) throw new Error("No such message");
	return mainThread(page).locator(`article[data-message-id="${id}"]`);
}

// Opens `title` from the sidebar (a new navigation).
async function openFromSidebar(page: Page, title: string): Promise<void> {
	await sidebar(page).getByRole("link", { name: title }).click();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
}

// Waits until the code of every reply is highlighted, so the thread's
// height no longer changes.
async function expectHighlighted(page: Page, count: number): Promise<void> {
	await expect(
		mainThread(page).locator("pre.shiki:has(span[style])"),
	).toHaveCount(count);
}

test.describe("restoring the main thread's position", () => {
	const COUNT = 6;
	let a: { id: string; messageIds: string[] };

	test.beforeEach(async ({ api, llm }) => {
		await seedConversation(api, llm, "Conversation B", 1);
		a = await seedConversation(api, llm, "Conversation A", COUNT);
	});

	test("puts the thread back at its start when coming back", async ({
		page,
	}) => {
		await page.goto("/");
		await openFromSidebar(page, "Conversation A");
		const main = mainThread(page);
		await expectHighlighted(page, COUNT);
		await expectBelowHeader(page, message(page, a.messageIds.at(-1)));

		await main.evaluate((element) => {
			element.scrollTop = 0;
		});
		await openFromSidebar(page, "Conversation B");
		await page.goBack();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Conversation A",
		);
		const first = message(page, a.messageIds[0]);
		await expect(first).toBeInViewport();
		await expect
			.poll(() => main.evaluate((e) => e.scrollTop))
			.toBeLessThanOrEqual(2);
		await expectHighlighted(page, COUNT);
		await expect(first).toBeInViewport();
		expect(await main.evaluate((e) => e.scrollTop)).toBeLessThanOrEqual(2);
	});

	test("puts a message in the middle back at the top when coming back", async ({
		page,
	}) => {
		await page.goto(`/c/${a.id}`);
		const main = mainThread(page);
		await expectHighlighted(page, COUNT);
		const middle = message(page, a.messageIds[COUNT - 1]);
		await middle.evaluate((element) => element.scrollIntoView());
		const before = await offsetInThread(page, middle);
		expect(await distanceFromEnd(main)).toBeGreaterThan(100);

		await openFromSidebar(page, "Conversation B");
		await page.goBack();
		await expect(middle).toBeVisible();
		await expect
			.poll(async () => Math.abs((await offsetInThread(page, middle)) - before))
			.toBeLessThanOrEqual(2);
		await expectHighlighted(page, COUNT);
		expect(
			Math.abs((await offsetInThread(page, middle)) - before),
		).toBeLessThanOrEqual(2);

		// Forward to B and back again keeps it.
		await page.goForward();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Conversation B",
		);
		await page.goBack();
		await expect(middle).toBeVisible();
		await expect
			.poll(async () => Math.abs((await offsetInThread(page, middle)) - before))
			.toBeLessThanOrEqual(2);
	});

	test("comes back at the end when it was left there", async ({ page }) => {
		await page.goto(`/c/${a.id}`);
		const main = mainThread(page);
		await expectHighlighted(page, COUNT);
		await wheel(page, main, 5000);
		await expectAtEnd(main);

		await openFromSidebar(page, "Conversation B");
		await page.goBack();
		await expect(message(page, a.messageIds[0])).toBeAttached();
		await expectAtEnd(main);
		await expectHighlighted(page, COUNT);
		await expectAtEnd(main);
	});

	// Adds a question and its reply to conversation A from elsewhere while the
	// page shows B, then goes back to A. Its refetch is held until `shown` has
	// checked what the page had.
	async function goBackToAdded(
		page: Page,
		api: ApiClient,
		llm: FakeLlm,
		shown: () => Promise<void>,
	): Promise<void> {
		await openFromSidebar(page, "Conversation B");
		await expect(assistantMessages(page)).toHaveCount(1);
		llm.reply(longReply(COUNT + 1));
		await sendMessage(
			api,
			a.id,
			a.messageIds.at(-1) ?? null,
			`Question ${COUNT + 1}`,
		);
		await waitForConversation(api, a.id);
		let release = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route(`**/api/conversations/${a.id}`, async (route) => {
			await released;
			await route.continue();
		});
		await page.goBack();
		await expect(assistantMessages(page)).toHaveCount(COUNT);
		await shown();
		release();
		await expect(assistantMessages(page)).toHaveCount(COUNT + 1);
		await expectHighlighted(page, COUNT + 1);
	}

	async function expectSendingGoesToEnd(
		page: Page,
		llm: FakeLlm,
	): Promise<void> {
		llm.reply(longReply(COUNT + 2));
		await send(page, "One more question");
		await expect(assistantMessages(page)).toHaveCount(COUNT + 2);
		const reply = assistantMessages(page).last();
		await expect(reply).toContainText(`Answer ${COUNT + 2}, paragraph 6`);
		await expect(reply).toHaveAttribute("aria-busy", "false");
		await expectAtEnd(mainThread(page));
	}

	test("keeps a message in the middle in place when coming back brings new messages", async ({
		page,
		api,
		llm,
	}) => {
		await page.goto(`/c/${a.id}`);
		const main = mainThread(page);
		await expectHighlighted(page, COUNT);
		const middle = message(page, a.messageIds[COUNT - 1]);
		await middle.evaluate((element) => element.scrollIntoView());
		const before = await offsetInThread(page, middle);
		const expectInPlace = () =>
			expect
				.poll(async () =>
					Math.abs((await offsetInThread(page, middle)) - before),
				)
				.toBeLessThanOrEqual(2);
		await goBackToAdded(page, api, llm, expectInPlace);
		await settledScrollTop(main);
		await expectInPlace();

		await expectSendingGoesToEnd(page, llm);
	});

	test("goes to the new end when it was left at the end", async ({
		page,
		api,
		llm,
	}) => {
		await page.goto(`/c/${a.id}`);
		const main = mainThread(page);
		await expectHighlighted(page, COUNT);
		await wheel(page, main, 5000);
		await expectAtEnd(main);
		await goBackToAdded(page, api, llm, () => expectAtEnd(main));
		await expectAtEnd(main);
		await expectSendingGoesToEnd(page, llm);
	});

	test("opens the conversation at its last reply from the sidebar", async ({
		page,
	}) => {
		await page.goto(`/c/${a.id}`);
		const main = mainThread(page);
		await expectHighlighted(page, COUNT);
		await main.evaluate((element) => {
			element.scrollTop = 0;
		});
		await expect.poll(() => distanceFromEnd(main)).toBeGreaterThan(100);

		await openFromSidebar(page, "Conversation B");
		await openFromSidebar(page, "Conversation A");
		await expectBelowHeader(page, message(page, a.messageIds.at(-1)));
	});

	test("comes back to a search hit where it was left, not at the hit", async ({
		page,
	}) => {
		const hitId = a.messageIds[COUNT];
		await page.goto(`/c/${a.id}?hit=${hitId}&q=Question`);
		const main = mainThread(page);
		const hit = message(page, hitId);
		await expect.poll(() => offsetInThread(page, hit)).toBeLessThanOrEqual(100);
		await expectHighlighted(page, COUNT);

		await main.evaluate((element) => {
			element.scrollTop = 0;
		});
		await openFromSidebar(page, "Conversation B");
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`hit=${hitId}`));
		await expect(message(page, a.messageIds[0])).toBeInViewport();
		await expect
			.poll(() => main.evaluate((e) => e.scrollTop))
			.toBeLessThanOrEqual(2);
	});

	test("stays at the quoted reply shown from an aside after coming back", async ({
		page,
		api,
		llm,
	}) => {
		const sourceId = a.messageIds[1];
		if (sourceId === undefined) throw new Error("No such message");
		const quote = "Answer 1, paragraph 1";
		llm.reply("Aside answer");
		const aside = await sendAside(api, a.id, sourceId, quote, "Tell me more");
		await waitForConversation(api, a.id);
		await page.goto(`/c/${a.id}?aside=${postedMessage(aside, "assistant").id}`);
		await expect(asideAssistantMessages(page)).toContainText(["Aside answer"]);
		await expectHighlighted(page, COUNT);

		const stream = llm.replyStream();
		await send(page, "One more question");
		await stream.request;
		const reply = assistantMessages(page).nth(COUNT);
		await stream.send(`${longReply(COUNT + 1)}\n\n`);
		await expect(reply).toContainText(`Answer ${COUNT + 1}, paragraph 6`);
		const middle = message(page, a.messageIds[COUNT]);
		await middle.evaluate((element) => element.scrollIntoView());
		await expect(middle).toBeInViewport();

		await openFromSidebar(page, "Conversation B");
		await page.goBack();
		await expect(middle).toBeInViewport();
		const source = message(page, sourceId);
		await expect(source).not.toBeInViewport();

		await asidePane(page)
			.getByRole("button", { name: quote, exact: true })
			.click();
		await expect(source).toBeInViewport();
		for (let i = 1; i <= 3; i++) {
			await stream.send(`More text ${i}.\n\n`);
			await expect(reply).toContainText(`More text ${i}.`);
			await expect(source).toBeInViewport();
		}
		await stream.finish();
		await expect(reply).toHaveAttribute("aria-busy", "false");
		await expect(source).toBeInViewport();
	});

	test("shows a conversation of math and code where it was left from the first frame", async ({
		page,
		api,
		llm,
	}) => {
		const c = await seedConversation(
			api,
			llm,
			"Conversation C",
			COUNT,
			mathReply,
		);
		await page.goto(`/c/${c.id}`);
		await expectHighlighted(page, COUNT);
		await expect(mainThread(page).locator(".katex-display")).toHaveCount(
			COUNT * 2,
		);
		const middleId = c.messageIds[COUNT + 1];
		const middle = message(page, middleId);
		// Part of the way into a reply.
		await middle.evaluate((element) => {
			element.scrollIntoView();
			const thread = element.closest("section");
			if (thread !== null) thread.scrollTop += 150;
		});
		const before = await middle.boundingBox();
		if (before === null) throw new Error("Not visible");

		await openFromSidebar(page, "Conversation B");
		await expect(middle).toHaveCount(0);
		const stopRecording = await recordFrames(
			page,
			`article[data-message-id="${middleId}"]`,
		);
		await page.goBack();
		await expect(middle).toBeVisible();
		await expectHighlighted(page, COUNT);
		await page.evaluate(() => document.fonts.ready);
		const tops = (await stopRecording()).map((frame) => frame.top);
		expect(tops.length).toBeGreaterThan(0);
		for (const top of tops) {
			expect(Math.abs(top - before.y)).toBeLessThanOrEqual(2);
		}
	});

	test("puts the thread back where it was before an aside was opened", async ({
		page,
		api,
		llm,
	}) => {
		const sourceId = a.messageIds[COUNT - 1];
		if (sourceId === undefined) throw new Error("No such message");
		llm.reply("Aside answer");
		await sendAside(
			api,
			a.id,
			sourceId,
			`Answer ${COUNT / 2}, paragraph 2`,
			"Tell me more",
		);
		await waitForConversation(api, a.id);
		await page.goto(`/c/${a.id}`);
		await expectHighlighted(page, COUNT);
		const source = message(page, sourceId);
		await source.evaluate((element) => {
			element.scrollIntoView();
			const thread = element.closest("section");
			if (thread !== null) thread.scrollTop += 100;
		});
		const before = await offsetInThread(page, source);

		await source.getByRole("button", { name: "1 aside" }).click();
		await page.getByRole("menuitem", { name: /paragraph 2/ }).click();
		await expect(asideAssistantMessages(page)).toContainText(["Aside answer"]);
		// Moved on while the aside was open.
		await mainThread(page).evaluate((element) => {
			element.scrollTop = 0;
		});
		await expect(source).not.toBeInViewport();

		await page.goBack();
		await expect(asidePane(page)).toHaveCount(0);
		await expect
			.poll(async () => Math.abs((await offsetInThread(page, source)) - before))
			.toBeLessThanOrEqual(2);
	});
});
