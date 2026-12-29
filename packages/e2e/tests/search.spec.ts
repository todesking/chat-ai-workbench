import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	createProject,
	getConversation,
	importConversation,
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
import { expectAtEnd, expectBelowHeader } from "../src/thread-scroll.ts";
import {
	asideAssistantMessages,
	asidePane,
	assistantMessages,
	chooseConversationAction,
	chooseProjectAction,
	mainThread,
	openGenerationsPanel,
	send,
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
		expect(text).not.toContain("Searching…");
	}
});

test("drops deleted conversations from the shown results", async ({
	page,
	api,
}) => {
	const project = await createProject(api, "Travel");
	await createConversation(api, {
		title: "Kyoto in a project",
		projectId: project.id,
	});
	await createConversation(api, { title: "Kyoto walks" });
	await createConversation(api, { title: "Kyoto food" });
	await page.goto("/search?q=kyoto");
	const titles = page
		.getByRole("list", { name: "Search results" })
		.getByRole("heading");
	await expect(titles).toHaveText([
		"Kyoto food",
		"Kyoto walks",
		"Kyoto in a project",
	]);

	await chooseProjectAction(page, "Travel", "Delete…");
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Delete project" })
		.click();
	await expect(titles).toHaveText(["Kyoto food", "Kyoto walks"]);

	await chooseConversationAction(page, "Kyoto walks", "Delete");
	await expect(titles).toHaveText(["Kyoto food"]);
	await expect(page).toHaveURL(/\/search\?q=kyoto$/);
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

// Opens `hit` from the search page in a conversation the page has shown before
// and that has got new messages (`add`) since, checking `shown` before and
// after the page knows of them (`updated`).
async function openHitInOutdated(
	page: Page,
	conversationId: string,
	steps: {
		hit: string;
		add: () => Promise<unknown>;
		shown: () => Promise<void>;
		updated: () => Promise<void>;
	},
): Promise<void> {
	const box = page.getByRole("searchbox", { name: "Search conversations" });
	await box.fill("zanzibar");
	await box.press("Enter");
	const link = hitLink(page, steps.hit);
	await expect(link).toBeVisible();
	await steps.add();
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(`**/api/conversations/${conversationId}`, async (route) => {
		await released;
		await route.continue();
	});
	await link.click();
	await steps.shown();
	release();
	await steps.updated();
	await nextFrames(page);
	await steps.shown();
}

test("stays at a hit when the conversation has got new messages", async ({
	page,
	api,
	llm,
}) => {
	const { conversationId: id, messageIds } = await importConversation(api, {
		title: "Islands",
		messages: [
			{ key: "q1", role: "user", content: "Tell me about islands" },
			{ key: "a1", role: "assistant", content: LONG_REPLY },
			{ key: "q2", role: "user", content: "Where is Zanzibar?" },
			{ key: "a2", role: "assistant", content: LONG_REPLY },
		],
	});
	const main = mainThread(page);
	const replies = assistantMessages(page);
	const hit = main.locator(`article[data-message-id="${messageIds.q2}"]`);
	await page.goto(`/c/${id}`);
	await expect(replies).toHaveCount(2);
	await openHitInOutdated(page, id, {
		hit: "Where is Zanzibar?",
		add: async () => {
			llm.reply(LONG_REPLY);
			await sendMessage(api, id, messageIds.a2 ?? null, "Third question");
			await waitForConversation(api, id);
		},
		shown: () => expectBelowHeader(page, hit),
		updated: () => expect(replies).toHaveCount(3),
	});

	llm.reply(LONG_REPLY);
	await send(page, "Fourth question");
	await expect(replies).toHaveCount(4);
	await expect(replies.last()).toContainText("Paragraph 40 ");
	await expect(replies.last()).toHaveAttribute("aria-busy", "false");
	await expectAtEnd(main);
});

test("stays at a hit in an aside that has got new messages", async ({
	page,
	api,
	llm,
}) => {
	const { conversationId: id, messageIds } = await importConversation(api, {
		title: "Spices",
		activeLeafKey: "a1",
		messages: [
			{ key: "q1", role: "user", content: "What do the islands trade?" },
			{ key: "a1", role: "assistant", content: "Cloves and nutmeg." },
			{
				key: "x1",
				role: "user",
				content: "Tell me about cloves",
				aside: { quote: "Cloves" },
			},
			{ key: "xa1", role: "assistant", content: LONG_REPLY },
			{ key: "x2", role: "user", content: "Are they from Zanzibar?" },
			{ key: "xa2", role: "assistant", content: LONG_REPLY },
		],
	});
	const replies = asideAssistantMessages(page);
	const hit = asidePane(page).locator(
		`article[data-message-id="${messageIds.x2}"]`,
	);
	await page.goto(`/c/${id}?aside=${messageIds.xa2}`);
	await expect(replies).toHaveCount(2);
	await openHitInOutdated(page, id, {
		hit: "Are they from Zanzibar?",
		add: async () => {
			llm.reply(LONG_REPLY);
			await sendMessage(api, id, messageIds.xa2 ?? null, "And nutmeg?");
			await waitForConversation(api, id);
		},
		shown: () => expect(hit).toBeInViewport({ ratio: 1 }),
		updated: () => expect(replies).toHaveCount(3),
	});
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

test.describe("the header of a conversation opened from the search", () => {
	const PROJECT = "Field notes of the East African coast survey";
	const TITLE = "How do the ferries run in the rainy season of the islands?";
	const JAPANESE =
		"雨季のダルエスサラームとザンジバルのあいだの連絡船はどのように運航しているのか";
	const URL = "https://ferries.example.com/timetables/2026/12/dar-es-salaam";

	function header(page: Page) {
		const box = mainThread(page).locator("header");
		const clear = box.getByRole("button", { name: "Clear search" });
		return {
			box,
			title: box.getByRole("heading", { level: 1 }),
			clear,
			query: box.getByText(/^Search: /),
			toc: box.getByRole("button", { name: "Table of contents" }),
			generations: box.getByRole("button", { name: "Generations" }),
			actions: box.getByRole("button", { name: "Conversation actions" }),
		};
	}

	async function rect(locator: Locator) {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not visible");
		return { ...box, right: box.x + box.width, bottom: box.y + box.height };
	}

	async function belowHeader(page: Page, target: Locator): Promise<number> {
		return (await rect(target)).y - (await rect(header(page).box)).bottom;
	}

	async function expectJustBelowHeader(page: Page, target: Locator) {
		await expect
			.poll(() => belowHeader(page, target))
			.toBeGreaterThanOrEqual(0);
		await expect.poll(() => belowHeader(page, target)).toBeLessThanOrEqual(40);
	}

	// A conversation with an aside under its first reply; returns its id and the
	// messages' ids (`question1`, `answer1`, ... and `aside`).
	async function importLongChat(api: ApiClient) {
		return importConversation(api, {
			title: TITLE,
			activeLeafKey: "answer4",
			messages: [
				...[1, 2, 3, 4].flatMap((n) => [
					{
						key: `question${n}`,
						role: "user" as const,
						content: `Question ${n} about Zanzibar`,
					},
					{
						key: `answer${n}`,
						role: "assistant" as const,
						content: `## Part ${n}\n\n${LONG_REPLY}`,
					},
				]),
				{
					key: "aside",
					parentKey: "answer2",
					role: "user" as const,
					content: "Which islands?",
					aside: { quote: "the history of the islands" },
				},
			],
		});
	}

	function article(page: Page, id: string | undefined): Locator {
		if (id === undefined) throw new Error("No such message");
		return mainThread(page).locator(`article[data-message-id="${id}"]`);
	}

	// The least width of the title, outside a project and in one.
	for (const [width, alone, inProject] of [
		[390, 190, 110],
		[360, 190, 110],
		[320, 170, 90],
	] as const) {
		test(`leaves room for the title and the search at ${width}px`, async ({
			page,
			api,
		}) => {
			await page.setViewportSize({ width, height: 800 });
			const project = await createProject(api, PROJECT);
			const parts = header(page);
			for (const title of [TITLE, JAPANESE]) {
				for (const projectId of [undefined, project.id]) {
					const { id } = await createConversation(api, { title, projectId });
					const crumb = parts.box.getByRole("link", { name: PROJECT });
					const heights: number[] = [];
					for (const query of [undefined, "ferries", JAPANESE, URL]) {
						const search =
							query === undefined ? "" : `?q=${encodeURIComponent(query)}`;
						await page.goto(`/c/${id}${search}`);
						await expect(parts.generations).toBeVisible();
						await expect(crumb).toHaveCount(projectId === undefined ? 0 : 1);

						const box = await rect(parts.box);
						const heading = await rect(parts.title);
						const toc = await rect(parts.toc);
						const generations = await rect(parts.generations);
						const actions = await rect(parts.actions);
						expect(heading.width).toBeGreaterThanOrEqual(
							projectId === undefined ? alone : inProject,
						);
						expect(heading.right).toBeLessThanOrEqual(toc.x);
						expect(generations.x - toc.right).toBeCloseTo(4, 1);
						expect(actions.x - generations.right).toBeCloseTo(4, 1);
						expect(actions.right).toBeLessThanOrEqual(box.right);
						expect(toc.y).toBeLessThan(heading.bottom);
						expect(generations.y).toBeLessThan(heading.bottom);
						expect(actions.y).toBeLessThan(heading.bottom);
						if (projectId !== undefined) {
							expect((await rect(crumb)).width).toBeGreaterThanOrEqual(40);
							expect((await rect(crumb)).right).toBeLessThan(heading.x);
						}
						if (query === undefined) {
							heights.push(box.height);
							continue;
						}
						const text = await rect(parts.query);
						const clear = await rect(parts.clear);
						expect(text.y).toBeGreaterThanOrEqual(heading.bottom);
						expect(text.width).toBeGreaterThanOrEqual(
							query === "ferries" ? 60 : 200,
						);
						expect(text.right).toBeLessThanOrEqual(clear.x);
						expect(clear.right).toBeLessThanOrEqual(box.right);
						expect(clear.bottom).toBeLessThanOrEqual(box.bottom);
					}
					// One line without a search.
					expect(heights).toEqual([52]);
				}
			}
		});
	}

	test("goes to two lines by the width of the thread, not of the screen", async ({
		page,
		api,
	}) => {
		const { conversationId, messageIds } = await importLongChat(api);
		const { title, clear, generations } = header(page);
		await page.goto(`/c/${conversationId}?q=zanzibar`);
		await expect(clear).toBeVisible();
		expect((await rect(clear)).y).toBeLessThan((await rect(title)).bottom);
		expect((await rect(clear)).right).toBeLessThan((await rect(generations)).x);

		await page.goto(
			`/c/${conversationId}?q=zanzibar&aside=${messageIds.aside ?? ""}`,
		);
		await expect(asidePane(page)).toBeVisible();
		await expect(clear).toBeVisible();
		expect((await rect(clear)).y).toBeGreaterThan((await rect(title)).bottom);
	});

	test("names the generations button, an icon at any width, in a tooltip", async ({
		page,
		api,
	}) => {
		const { conversationId } = await importLongChat(api);
		const { title, generations } = header(page);
		const tooltip = page.getByRole("tooltip");
		await page.goto(`/c/${conversationId}`);
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 800 });
			await expect(tooltip).toHaveCount(0);
			await generations.hover();
			await expect(tooltip).toHaveText("Generations");
			const button = await rect(generations);
			expect(button.width).toBeLessThan(40);
			// Each of these is a single move, with none after it.
			await title.hover();
			await expect(tooltip).toHaveCount(0);
			await generations.hover();
			await expect(tooltip).toHaveText("Generations");
			await page.mouse.move(button.x + button.width / 2, -5);
			await expect(tooltip).toHaveCount(0);
		}
	});

	test("does not cover the hit, nor what the table of contents goes to", async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width: 390, height: 800 });
		const { conversationId, messageIds } = await importLongChat(api);
		for (const key of ["question3", "answer3"]) {
			await page.goto(
				`/c/${conversationId}?q=zanzibar&hit=${messageIds[key] ?? ""}`,
			);
			await expect(header(page).clear).toBeVisible();
			const hit = article(page, messageIds[key]);
			await expect(hit).toBeInViewport();
			await expectJustBelowHeader(page, hit);
		}

		await header(page).toc.click();
		const sheet = page.getByRole("dialog", { name: "Table of contents" });
		await sheet.getByRole("button", { name: "Part 2", exact: true }).click();
		await expect(sheet).toHaveCount(0);
		await expectJustBelowHeader(
			page,
			mainThread(page).getByRole("heading", { name: "Part 2", exact: true }),
		);
	});

	test("does not cover the reply an aside is about", async ({ page, api }) => {
		const { conversationId, messageIds } = await importLongChat(api);
		await page.goto(
			`/c/${conversationId}?q=zanzibar&aside=${messageIds.aside ?? ""}`,
		);
		await expect(header(page).clear).toBeVisible();
		const source = article(page, messageIds.answer2);
		await expect(source).not.toBeInViewport();
		await asidePane(page)
			.getByRole("button", { name: "the history of the islands", exact: true })
			.click();
		await expect(source).toBeInViewport();
		await expectJustBelowHeader(page, source);
	});

	test("leaves the thread in place when coming back and when the search is cleared", async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width: 390, height: 800 });
		const { conversationId, messageIds } = await importLongChat(api);
		await page.goto(
			`/c/${conversationId}?q=zanzibar&hit=${messageIds.answer3 ?? ""}`,
		);
		const hit = article(page, messageIds.answer3);
		await expect(header(page).clear).toBeVisible();
		await expectJustBelowHeader(page, hit);
		const top = (await rect(hit)).y;
		const moved = async () => Math.abs((await rect(hit)).y - top);

		const panel = await openGenerationsPanel(page);
		await panel.getByRole("link", { name: "Open in page" }).click();
		await expect(page).toHaveURL(/\/generations\?/);
		await page.goBack();
		await expect(header(page).clear).toBeVisible();
		await expect.poll(moved).toBeLessThanOrEqual(2);

		await header(page).clear.click();
		await expect(header(page).clear).toHaveCount(0);
		await expect.poll(moved).toBeLessThanOrEqual(2);
	});
});
