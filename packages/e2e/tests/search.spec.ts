import type { Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	getConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { pngBytes } from "../src/png.ts";
import { nextFrames } from "../src/selection.ts";
import {
	asidePane,
	assistantMessages,
	mainThread,
	userMessages,
} from "../src/ui.ts";

// A reply long enough that the end of the thread is far from its start.
const LONG_REPLY = Array.from(
	{ length: 40 },
	(_, i) => `Paragraph ${i + 1} about the history of the islands.`,
).join("\n\n");

// The number of ranges highlighted as search terms on the page.
async function highlightCount(page: Page): Promise<number> {
	return page.evaluate(() => CSS.highlights.get("search-match")?.size ?? 0);
}

// The text of those ranges that are still on the page, in document order.
async function highlightedTexts(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const ranges: Range[] = [];
		CSS.highlights.get("search-match")?.forEach((range) => {
			if (range instanceof Range && range.startContainer.isConnected) {
				ranges.push(range);
			}
		});
		return ranges
			.toSorted((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b))
			.map((range) => range.toString());
	});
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

test("does not search with the Enter that commits an IME conversion", async ({
	page,
}) => {
	await page.goto("/");
	const box = page.getByRole("searchbox", { name: "Search conversations" });
	await box.click();
	// The keydowns the page gets, to know that they are those of a conversion.
	await box.evaluate((element) => {
		element.addEventListener("keydown", (event) => {
			if (!(event instanceof KeyboardEvent)) return;
			const { key, isComposing } = event;
			element.dataset.keys = `${element.dataset.keys ?? ""}${key}:${isComposing} `;
		});
	});
	const cdp = await page.context().newCDPSession(page);
	const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 229 };
	await cdp.send("Input.imeSetComposition", {
		text: "きょうと",
		selectionStart: 4,
		selectionEnd: 4,
	});
	await expect(box).toHaveValue("きょうと");
	await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...enter });
	await cdp.send("Input.insertText", { text: "京都" });
	await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
	await expect(box).toHaveValue("京都");
	await expect(box).toHaveAttribute("data-keys", "Enter:true ");
	await nextFrames(page);
	await expect(page).toHaveURL(/\/$/);

	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(
		new RegExp(`/search\\?q=${encodeURIComponent("京都")}$`),
	);
});

test("keeps the previous results while the next ones load", async ({
	page,
	api,
}) => {
	for (const title of ["Kyoto walks", "Kyoto food", "Osaka food"]) {
		await createConversation(api, { title });
	}
	await page.goto("/search?q=kyoto");
	const titles = page
		.getByRole("list", { name: "Search results" })
		.getByRole("heading");
	await expect(titles).toHaveText(["Kyoto food", "Kyoto walks"]);

	// Answers each search once the test lets it.
	const waiting: (() => void)[] = [];
	await page.route(/\/api\/search\?/, async (route) => {
		await new Promise<void>((resolve) => waiting.push(resolve));
		await route.continue();
	});
	const box = page.getByRole("searchbox", { name: "Search query" });
	const stopRecording = await recordFrames(page, "main");
	const type = async (key: string, url: RegExp, shown: string[]) => {
		await box.press(key);
		await expect(page).toHaveURL(url);
		await expect.poll(() => waiting.length).toBe(1);
		await nextFrames(page);
		await expect(titles).toHaveText(shown);
		waiting.shift()?.();
	};
	await box.press("End");
	await type("Space", /q=kyoto(\+|%20)$/, ["Kyoto food", "Kyoto walks"]);
	await type("f", /q=kyoto(\+|%20)f$/, ["Kyoto food", "Kyoto walks"]);
	await expect(titles).toHaveText(["Kyoto food"]);

	const frames = await stopRecording();
	expect(frames.length).toBeGreaterThan(1);
	for (const { text } of frames) {
		expect(text).toContain("Kyoto food");
		expect(text).not.toContain("Searching...");
	}
});

test("keeps a hit in view while the content above it grows", async ({
	page,
	api,
	llm,
}) => {
	// Content that gets its height after it is first shown: an image, a
	// diagram, highlighted code and math (its fonts).
	const image = await parseResponse(
		api.api.blobs.$post({
			form: {
				file: new File([pngBytes(200, 150)], "dot.png", {
					type: "image/png",
				}),
			},
		}),
	);
	const conversation = await createConversation(api, { title: "Islands" });
	llm.reply(
		[
			"Here is a diagram:",
			"```mermaid\nflowchart TD\n  A --> B\n  B --> C\n  C --> D\n```",
			"```ts\nconst answer = 42;\n```",
			"$$\n\\sum_{k=1}^{n} \\frac{x_k^2}{1 + \\sqrt{y_k}}\n$$",
		].join("\n\n"),
	);
	const first = await parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversation.id },
			json: {
				parentId: null,
				message: {
					role: "user",
					content: [
						{
							type: "file",
							blobHash: image.hash,
							mediaType: "image/png",
							filename: "dot.png",
						},
						{ type: "text", text: "Tell me about islands" },
					],
				},
				generate: {},
			},
		}),
	);
	await waitForConversation(api, conversation.id);
	llm.reply(LONG_REPLY);
	const second = await sendMessage(
		api,
		conversation.id,
		postedMessage(first, "assistant").id,
		"What is the capital of Zanzibar?",
	);
	await waitForConversation(api, conversation.id);

	// Loads the pages' own scripts before the others are held.
	const other = await createConversation(api, { title: "Other chat" });
	await page.goto(`/c/${other.id}`);
	const box = page.getByRole("searchbox", { name: "Search conversations" });
	await box.fill("zanzibar");
	await box.press("Enter");
	const link = hitLink(page, "What is the capital of Zanzibar?");
	await expect(link).toBeVisible();
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(/\/(assets|api\/blobs)\//, async (route) => {
		await released;
		await route.continue();
	});
	await link.click();

	const main = mainThread(page);
	const hit = main.locator(
		`article[data-message-id="${postedMessage(second, "user").id}"]`,
	);
	const reply = assistantMessages(page).first();
	const belowHeader = async () => {
		const header = await main.locator("header").first().boundingBox();
		const message = await hit.boundingBox();
		if (header === null || message === null) throw new Error("Not visible");
		return message.y - (header.y + header.height);
	};
	const heightAbove = () =>
		hit.evaluate((element) => {
			const thread = element.closest("section");
			if (thread === null) throw new Error("No thread");
			return thread.scrollTop + element.getBoundingClientRect().top;
		});
	await expect(hit).toBeInViewport({ ratio: 1 });
	await expect(reply.getByText("Drawing the diagram…")).toBeAttached();
	const thumbnail = userMessages(page).first().getByRole("img");
	await expect(thumbnail).toHaveJSProperty("naturalWidth", 0);
	const before = await belowHeader();
	expect(before).toBeGreaterThanOrEqual(0);
	expect(before).toBeLessThan(60);
	const above = await heightAbove();

	const stopRecording = await recordFrames(
		page,
		`article[data-message-id="${postedMessage(second, "user").id}"]`,
	);
	release();
	await expect(reply.locator("[data-mermaid-diagram] svg")).toBeAttached();
	await expect(reply.locator("pre.shiki span[style]").first()).toBeAttached();
	await expect(thumbnail).not.toHaveJSProperty("naturalWidth", 0);
	await page.evaluate(() => document.fonts.ready);
	await nextFrames(page);
	expect(await heightAbove()).toBeGreaterThan(above + 100);
	expect(await belowHeader()).toBeGreaterThanOrEqual(0);
	// Not moved by more than rounding, at any time.
	const tops = (await stopRecording()).map((frame) => frame.top);
	expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(8);
});

test("highlights the terms as a reply opened from the search streams", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Spices" });
	const stream = llm.replyStream();
	const posted = await sendMessage(
		api,
		conversation.id,
		null,
		"What do they grow?",
	);
	await stream.request;
	await stream.send("Zanzibar grows cloves.\n\n");
	const reply = postedMessage(posted, "assistant");
	await expect
		.poll(async () =>
			JSON.stringify((await getConversation(api, conversation.id)).messages),
		)
		.toContain("Zanzibar grows");

	await page.goto("/search?q=zanzibar");
	await hitLink(page, "Zanzibar grows cloves.").click();
	await expect(page).toHaveURL(new RegExp(`hit=${reply.id}`));
	const message = assistantMessages(page).first();
	await expect(message).toHaveAttribute("aria-busy", "true");
	await expect.poll(() => highlightCount(page)).toBe(1);

	// Split inside the term, and in text that follows other parts.
	await stream.send("The market of Zanz");
	await expect(message).toContainText("The market of Zanz");
	expect(await highlightCount(page)).toBe(1);
	await stream.send("ibar is old.\n\n- **Zanzibar** town\n- ZANZIBAR island\n");
	await expect(message).toContainText("ZANZIBAR island");
	await expect
		.poll(() => highlightedTexts(page))
		.toEqual(["Zanzibar", "Zanzibar", "Zanzibar", "ZANZIBAR"]);

	await stream.finish();
	await expect(message).toHaveAttribute("aria-busy", "false");
	await expect
		.poll(() => highlightedTexts(page))
		.toEqual(["Zanzibar", "Zanzibar", "Zanzibar", "ZANZIBAR"]);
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
