import type { Page } from "@playwright/test";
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
import { asidePane, mainThread } from "../src/ui.ts";

// A reply long enough that the end of the thread is far from its start.
const LONG_REPLY = Array.from(
	{ length: 40 },
	(_, i) => `Paragraph ${i + 1} about the history of the islands.`,
).join("\n\n");

// The number of ranges highlighted as search terms on the page.
async function highlightCount(page: Page): Promise<number> {
	return page.evaluate(() => CSS.highlights.get("search-match")?.size ?? 0);
}

// The link of the search result hit showing `text`.
function hitLink(page: Page, text: string) {
	return page
		.getByRole("list", { name: "Hits" })
		.getByRole("link")
		.filter({ hasText: text });
}

test("searches conversations from the sidebar", async ({ page, api, llm }) => {
	const kyoto = await createConversation(api, { title: "Kyoto day trip" });
	llm.reply("The rapid train takes about thirty minutes.");
	const posted = await sendMessage(
		api,
		kyoto.id,
		null,
		"Which train goes from Osaka to Kyoto?",
	);
	await waitForConversation(api, kyoto.id);
	const other = await createConversation(api, { title: "Dinner ideas" });
	llm.reply("Try a vegetable curry.");
	await sendMessage(api, other.id, null, "What should I cook tonight?");
	await waitForConversation(api, other.id);

	await page.goto("/");
	const box = page.getByRole("searchbox", { name: "Search conversations" });
	await box.fill("kyoto");
	await box.press("Enter");

	await expect(page).toHaveURL(/\/search\?q=kyoto$/);
	const results = page.getByRole("list", { name: "Search results" });
	const cards = results.getByRole("listitem").filter({
		has: page.getByRole("heading"),
	});
	await expect(cards).toHaveCount(1);
	const title = cards.getByRole("link", { name: "Kyoto day trip" });
	await expect(title).toBeVisible();
	await expect(title.locator("mark")).toHaveText("Kyoto");
	await expect(results).not.toContainText("Dinner ideas");

	const hit = cards.getByRole("list", { name: "Hits" }).getByRole("link");
	await expect(hit).toHaveCount(1);
	await expect(hit).toContainText("Which train goes from Osaka to Kyoto?");
	await expect(hit.locator("mark")).toHaveText("Kyoto");
	const userMessage = postedMessage(posted, "user");
	await expect(hit).toHaveAttribute(
		"href",
		`/c/${kyoto.id}?hit=${userMessage.id}&q=kyoto`,
	);

	await hit.click();
	await expect(page).toHaveURL(
		new RegExp(`/c/${kyoto.id}\\?hit=${userMessage.id}&q=kyoto$`),
	);
	await expect(page.getByRole("article", { name: "User message" })).toHaveText(
		/Which train goes from Osaka to Kyoto\?/,
	);
});

test("opens a hit on another branch from the search page", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Islands" });
	llm.reply("There are many islands.");
	const first = await sendMessage(
		api,
		conversation.id,
		null,
		"Tell me about islands",
	);
	const replyId = postedMessage(first, "assistant").id;
	await waitForConversation(api, conversation.id);
	llm.reply(LONG_REPLY);
	const hit = await sendMessage(
		api,
		conversation.id,
		replyId,
		"What is the capital of Zanzibar?",
	);
	const hitId = postedMessage(hit, "user").id;
	await waitForConversation(api, conversation.id);
	// A sibling question moves the active leaf off the hit's branch.
	llm.reply("Madagascar is the largest.");
	await sendMessage(api, conversation.id, replyId, "Which one is the largest?");
	await waitForConversation(api, conversation.id);

	await page.goto("/search?q=zanzibar");
	const link = hitLink(page, "What is the capital of Zanzibar?");
	await expect(link).toContainText("Other branch");
	await link.click();

	await expect(page).toHaveURL(
		new RegExp(`/c/${conversation.id}\\?.*hit=${hitId}`),
	);
	const message = mainThread(page).locator(
		`article[data-message-id="${hitId}"]`,
	);
	await expect(message).toHaveText(/What is the capital of Zanzibar\?/);
	await expect(message).toBeInViewport();
	await expect(mainThread(page)).not.toContainText("Which one is the largest?");
	await expect(page.getByText("Search: zanzibar")).toBeVisible();
	await expect.poll(() => highlightCount(page)).toBe(1);

	// Clearing the search keeps the branch and drops the highlight.
	await page.getByRole("button", { name: "Clear search" }).click();
	await expect(page).not.toHaveURL(/[?&](hit|q)=/);
	await expect(message).toBeVisible();
	await expect.poll(() => highlightCount(page)).toBe(0);
});

// Opens a hit in an aside from the search page and checks that the aside
// pane (a sheet on narrow screens) shows it.
async function openAsideHit({
	page,
	api,
	llm,
}: {
	page: Page;
	api: ApiClient;
	llm: FakeLlm;
}) {
	const conversation = await createConversation(api, { title: "Spices" });
	llm.reply("The islands trade cloves and nutmeg.");
	const first = await sendMessage(
		api,
		conversation.id,
		null,
		"What do the islands trade?",
	);
	const replyId = postedMessage(first, "assistant").id;
	await waitForConversation(api, conversation.id);
	llm.reply(LONG_REPLY);
	const aside = await sendAside(
		api,
		conversation.id,
		replyId,
		"cloves",
		"Are the cloves from Zanzibar?",
	);
	const hitId = postedMessage(aside, "user").id;
	await waitForConversation(api, conversation.id);

	await page.goto("/search?q=zanzibar");
	const link = hitLink(page, "Are the cloves from Zanzibar?");
	await expect(link).toContainText("Aside");
	await link.click();

	await expect(page).toHaveURL(
		new RegExp(`/c/${conversation.id}\\?.*aside=${hitId}`),
	);
	const message = asidePane(page).locator(
		`article[data-message-id="${hitId}"]`,
	);
	await expect(message).toHaveText(/Are the cloves from Zanzibar\?/);
	await expect(message).toBeInViewport();
	await expect.poll(() => highlightCount(page)).toBe(1);
}

test("opens a hit in an aside from the search page", openAsideHit);

test.describe("on a narrow screen", () => {
	test.use({ viewport: { width: 800, height: 900 } });

	test("opens a hit in the aside sheet from the search page", openAsideHit);
});
