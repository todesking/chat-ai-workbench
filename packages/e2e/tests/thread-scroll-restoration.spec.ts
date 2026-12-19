import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { mainThread, sidebar } from "../src/ui.ts";

// How far from the very end a thread may be and still count as at its end
// (sub-pixel layout).
const END_SLACK_PX = 2;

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

// A conversation of `count` questions with long answers; returns its id and
// its messages' ids in order.
async function seedConversation(
	api: ApiClient,
	llm: FakeLlm,
	title: string,
	count: number,
): Promise<{ id: string; messageIds: string[] }> {
	const conversation = await createConversation(api, { title });
	const messageIds: string[] = [];
	let parentId: string | null = null;
	for (let n = 1; n <= count; n++) {
		llm.reply(longReply(n));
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

function distanceFromEnd(scroller: Locator): Promise<number> {
	return scroller.evaluate(
		(element) =>
			element.scrollHeight - element.scrollTop - element.clientHeight,
	);
}

async function expectAtEnd(scroller: Locator): Promise<void> {
	await expect
		.poll(() => distanceFromEnd(scroller))
		.toBeLessThanOrEqual(END_SLACK_PX);
}

// How far the top of `target` is from the top of the main thread.
async function offsetInThread(page: Page, target: Locator): Promise<number> {
	const thread = await mainThread(page).boundingBox();
	const box = await target.boundingBox();
	if (thread === null || box === null) throw new Error("Not visible");
	return box.y - thread.y;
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
		await expectAtEnd(main);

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
		await expectAtEnd(main);

		await openFromSidebar(page, "Conversation B");
		await page.goBack();
		await expect(message(page, a.messageIds[0])).toBeAttached();
		await expectAtEnd(main);
		await expectHighlighted(page, COUNT);
		await expectAtEnd(main);
	});

	test("opens the conversation at its end from the sidebar", async ({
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
		await expectAtEnd(main);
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
});
