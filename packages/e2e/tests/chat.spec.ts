import type { Locator } from "@playwright/test";
import {
	createConversation,
	postedMessage,
	regenerate,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asidePane,
	asideUserMessages,
	assistantMessages,
	mainThread,
	userMessages,
} from "../src/ui.ts";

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

// No spaces, hyphens or other break opportunities after the scheme.
const LONG_URL = `https://example.com/${"abcdefghij".repeat(30)}`;

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("Not visible");
	return box;
}

// Checks that the text of `locator` is not cut off on the right.
async function expectNotCut(locator: Locator) {
	expect(
		await locator.evaluate((e) => e.scrollWidth - e.clientWidth),
	).toBeLessThanOrEqual(0);
}

// Checks that `scroller` does not scroll sideways and that each of `items`
// lies within its width.
async function expectWithinWidth(scroller: Locator, items: Locator[]) {
	await expectNotCut(scroller);
	const frame = await boxOf(scroller);
	for (const item of items) {
		const box = await boxOf(item);
		expect(box.x).toBeGreaterThanOrEqual(frame.x);
		expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
	}
}

// How many lines the text of `locator` takes up.
async function lineCount(locator: Locator): Promise<number> {
	return locator.evaluate((element) =>
		Math.round(
			element.clientHeight /
				Number.parseFloat(getComputedStyle(element).lineHeight),
		),
	);
}

// Prose without anything that needs breaking up.
const PROSE = `The committee considered several alternative explanations, nevertheless acknowledging considerable uncertainty throughout. 長い文章を画面の幅に合わせて折り返すときも、英語の単語 (internationalization) は途中で切らず、句読点は行の頭に置かない。`;

// Checks that the text of `locator` is wrapped, but only where lines of
// prose may break: not inside its Latin words, nor before 、 and 。.
async function expectWrappedAsProse(locator: Locator) {
	const found = await locator.evaluate((element) => {
		const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		const tops = new Set<number>();
		const broken: string[] = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.nodeValue ?? "";
			for (const match of text.matchAll(/[A-Za-z]+|.[、。]/g)) {
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const lines = new Set(
					[...range.getClientRects()].map((rect) => Math.round(rect.bottom)),
				);
				if (lines.size > 1) broken.push(match[0]);
				for (const line of lines) tops.add(line);
			}
		}
		return { broken, lines: tops.size };
	});
	expect(found.lines).toBeGreaterThan(1);
	expect(found.broken).toEqual([]);
}

for (const [name, viewport] of [
	["a wide screen", { width: 1280, height: 720 }],
	["a narrow screen", { width: 600, height: 900 }],
] as const) {
	test.describe(`on ${name}`, () => {
		test.use({ viewport });

		test("wraps a long URL in the messages instead of overflowing the thread", async ({
			page,
			api,
			llm,
		}) => {
			const reply = `See ${LONG_URL} and \`${LONG_URL}\`.`;
			llm.reply(reply);
			const conversation = await createConversation(api, { title: "URLs" });
			const posted = await sendMessage(api, conversation.id, null, LONG_URL);
			await waitForConversation(api, conversation.id);
			llm.reply(reply);
			await sendAside(
				api,
				conversation.id,
				postedMessage(posted, "assistant").id,
				LONG_URL,
				LONG_URL,
			);
			const { messages } = await waitForConversation(api, conversation.id);
			const asideReplyId = messages.at(-1)?.id;

			await page.goto(`/c/${conversation.id}`);
			const userText = userMessages(page).getByText(LONG_URL, { exact: true });
			const replyMessage = assistantMessages(page);
			await expect(replyMessage.getByRole("link")).toBeVisible();
			await expectWithinWidth(mainThread(page), [
				userText,
				replyMessage.getByRole("link", { name: LONG_URL }),
				replyMessage.locator("code", { hasText: LONG_URL }),
			]);

			await userMessages(page).getByRole("button", { name: "Edit" }).click();
			const editor = mainThread(page).getByRole("textbox", {
				name: "Edit message",
			});
			await expect(editor).toHaveValue(LONG_URL);
			await expectWithinWidth(mainThread(page), [editor]);
			await page.keyboard.press("Escape");
			await expect(editor).toHaveCount(0);

			// The quotes listed under "1 aside" show their first two lines.
			await replyMessage.getByRole("button", { name: "1 aside" }).click();
			const menu = page.getByRole("menu");
			await animationsFinished(menu);
			const listed = menu.getByText(LONG_URL, { exact: true });
			await expectNotCut(listed);
			expect(await lineCount(listed)).toBe(2);
			await expectWithinWidth(menu, [listed]);
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);

			await page.goto(`/c/${conversation.id}?aside=${asideReplyId}`);
			await expect(asideAssistantMessages(page)).toHaveAttribute(
				"aria-busy",
				"false",
			);
			await animationsFinished(asidePane(page));
			const quote = asidePane(page)
				.getByText(LONG_URL, { exact: true })
				.first();
			// The quote shows its first two lines rather than one cut-off line.
			await expectNotCut(quote);
			expect(await lineCount(quote)).toBe(2);
			await expectWithinWidth(asidePane(page), [
				quote,
				asideUserMessages(page).getByText(LONG_URL, { exact: true }),
				asideAssistantMessages(page).getByRole("link", { name: LONG_URL }),
				asideAssistantMessages(page).locator("code", { hasText: LONG_URL }),
			]);
		});

		test("wraps a long URL in a failed reply's error", async ({
			page,
			api,
			llm,
		}) => {
			const message = `Refused ${LONG_URL}`;
			llm.replyError(400, message);
			const conversation = await createConversation(api, { title: "Error" });
			const posted = await sendMessage(api, conversation.id, null, "Question");
			await waitForConversation(api, conversation.id);
			llm.replyError(400, message);
			const aside = await sendAside(
				api,
				conversation.id,
				postedMessage(posted, "assistant").id,
				"Refused",
				"Why?",
			);
			await waitForConversation(api, conversation.id);

			const expectErrorWrapped = async (thread: Locator, reply: Locator) => {
				const error = reply.getByText(message, { exact: true });
				await expect(error).toBeVisible();
				await reply.getByText("Provider response").click();
				const details = reply.locator("pre");
				await expect(details).toContainText(LONG_URL);
				await expectWithinWidth(thread, [error, details]);
				await expectNotCut(details);
			};
			await page.goto(`/c/${conversation.id}`);
			await expectErrorWrapped(mainThread(page), assistantMessages(page));

			await page.goto(
				`/c/${conversation.id}?aside=${postedMessage(aside, "assistant").id}`,
			);
			await expect(asideAssistantMessages(page)).toBeVisible();
			await animationsFinished(asidePane(page));
			await expectErrorWrapped(asidePane(page), asideAssistantMessages(page));
		});

		test("wraps prose between its words", async ({ page, api, llm }) => {
			llm.replyError(400, PROSE);
			const conversation = await createConversation(api, { title: "Prose" });
			const posted = await sendMessage(api, conversation.id, null, PROSE);
			await waitForConversation(api, conversation.id);
			llm.replyError(400, PROSE);
			const aside = await sendAside(
				api,
				conversation.id,
				postedMessage(posted, "assistant").id,
				PROSE,
				PROSE,
			);
			await waitForConversation(api, conversation.id);

			await page.goto(`/c/${conversation.id}`);
			await expectWrappedAsProse(
				userMessages(page).getByText(PROSE, { exact: true }),
			);
			const reply = assistantMessages(page);
			await expectWrappedAsProse(reply.getByText(PROSE, { exact: true }));
			await reply.getByRole("button", { name: "1 aside" }).click();
			const menu = page.getByRole("menu");
			await animationsFinished(menu);
			await expectWrappedAsProse(menu.getByText(PROSE, { exact: true }));

			await page.goto(
				`/c/${conversation.id}?aside=${postedMessage(aside, "assistant").id}`,
			);
			await expect(asideAssistantMessages(page)).toBeVisible();
			await animationsFinished(asidePane(page));
			await expectWrappedAsProse(
				asidePane(page).getByRole("button", { name: PROSE, exact: true }),
			);
			await expectWrappedAsProse(
				asideUserMessages(page).getByText(PROSE, { exact: true }),
			);
			await expectWrappedAsProse(
				asideAssistantMessages(page).getByText(PROSE, { exact: true }),
			);
		});
	});
}

// Checks that the texts and the buttons in the last row of `message` are
// within the row, and that no text is over a button.
async function expectLastRowInOrder(message: Locator) {
	const info = message.locator("p", { has: message.page().getByRole("time") });
	const row = info.locator("xpath=..");
	const buttons = await row.getByRole("button").all();
	expect(buttons.length).toBeGreaterThan(1);
	await expectWithinWidth(row, [info, ...buttons]);
	await expectNotCut(info);
	const text = await boxOf(info);
	for (const button of buttons) {
		const box = await boxOf(button);
		expect(
			box.x >= text.x + text.width ||
				box.x + box.width <= text.x ||
				box.y >= text.y + text.height ||
				box.y + box.height <= text.y,
		).toBe(true);
	}
}

for (const model of [
	"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview",
	// Without a place to break it.
	"model_".repeat(15),
]) {
	test(`keeps the last rows of the messages in order with the model ${model}`, async ({
		page,
		api,
	}) => {
		const { id } = await createConversation(api, { title: "Rows" });
		const patch = { model };
		const posted = await sendMessage(api, id, null, "Question", patch);
		await waitForConversation(api, id);
		const questionId = postedMessage(posted, "user").id;
		const second = await regenerate(api, id, questionId, patch);
		await waitForConversation(api, id);
		const aside = await sendAside(
			api,
			id,
			postedMessage(second, "assistant").id,
			"Fake",
			"Why?",
		);
		await waitForConversation(api, id);

		for (const width of [320, 390, 600, 1280]) {
			await test.step(`${width}px`, async () => {
				await page.setViewportSize({ width, height: 844 });
				await page.goto(`/c/${id}`);
				const reply = assistantMessages(page);
				await expect(reply.getByText("2/2")).toBeVisible();
				await expect(reply.getByText(model)).toBeVisible();
				await expectLastRowInOrder(reply);
				await expectLastRowInOrder(userMessages(page));
				await expectNotCut(mainThread(page));

				await page.goto(
					`/c/${id}?aside=${postedMessage(aside, "assistant").id}`,
				);
				await expect(asideAssistantMessages(page)).toBeVisible();
				await animationsFinished(asidePane(page));
				await expectLastRowInOrder(asideAssistantMessages(page));
				await expectLastRowInOrder(asideUserMessages(page));
			});
		}
	});
}

// The characters of the texts in `locator`: where each is within it, and its
// weight, slant and strike.
async function charactersOf(locator: Locator) {
	return locator.evaluate((root) => {
		const origin = root.getBoundingClientRect();
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		const characters: string[] = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			if (!(node instanceof Text) || parent === null) continue;
			const { fontWeight, fontStyle } = getComputedStyle(parent);
			const struck = parent.closest("del") !== null;
			for (let i = 0; i < node.length; i++) {
				range.setStart(node, i);
				range.setEnd(node, i + 1);
				const box = range.getBoundingClientRect();
				if (box.width === 0) continue;
				const x = Math.round(box.x - origin.x);
				const y = Math.round(box.y - origin.y);
				characters.push(
					`${node.data[i]} at ${x},${y} ${fontWeight} ${fontStyle}${struck ? " struck" : ""}`,
				);
			}
		}
		return characters;
	});
}

const MIXED_REPLY = `# 船の時刻

日本語の文では、**干潮のとき**に船が遅れることがあり、*強い風*の日は~~すべて~~ほとんどの便が欠航になります。時刻表は**「毎月」**変わるので、出発の前に港の窓口で確かめてください。

The ferries leave **in the morning** and *at noon*, and the ${"`departure(day)`"} of a [timetable](https://example.com/) may be late when the tide is low.

- 一つ目の項目は、折り返しの起きる長さの文で、**太字の部分**が行の途中から次の行へ続くことがあります。
- A second item with **strong words** in it, long enough to go on in the next line on a narrow screen.

| 船 | 車 |
| --- | --- |
| Kilimanjaro | **載せられない**ので、荷物だけ |`;

for (const [screen, viewport] of [
	["wide", { width: 1280, height: 900 }],
	["narrow", { width: 390, height: 844 }],
] as const) {
	test.describe(`on a ${screen} screen`, () => {
		test.use({ viewport });

		// The texts are wrapped in spans when the reply finishes.
		test("keeps the lines and the emphasis of a reply when it finishes", async ({
			page,
			api,
			llm,
		}) => {
			const { id } = await createConversation(api, { title: "Ferries" });
			const reply = llm.replyStream();
			await sendMessage(api, id, null, "Question");
			await page.goto(`/c/${id}`);
			await reply.send(MIXED_REPLY);
			const message = assistantMessages(page);
			const text = message.locator("[data-message-text]");
			await expect(text).toContainText("荷物だけ");
			await expect(text.locator("[data-source-leaf]")).toHaveCount(0);
			const before = await charactersOf(text);
			expect(before.length).toBeGreaterThan(300);
			expect(before.filter((c) => c.endsWith(" struck"))).toHaveLength(3);
			expect(before.some((c) => c.startsWith("干") && / [67]00 /.test(c))).toBe(
				true,
			);

			await reply.finish();
			await expect(message).toHaveAttribute("aria-busy", "false");
			await expect(text.locator("[data-source-leaf]").first()).toBeAttached();
			expect(await charactersOf(text)).toEqual(before);
		});
	});
}
