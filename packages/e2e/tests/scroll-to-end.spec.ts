import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	importConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { e2eConfig } from "../src/server.ts";
import {
	distanceFromEnd,
	expectAtEnd,
	settledScrollTop,
	wheel,
} from "../src/thread-scroll.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asidePane,
	asideUserMessages,
	askButton,
	askDialog,
	assistantMessages,
	composer,
	mainThread,
	send,
} from "../src/ui.ts";

function paragraph(n: number): string {
	return `Paragraph ${n} ${"goes on with more words to wrap over several lines of the thread, ".repeat(6)}`;
}

function codeLines(n: number, count: number): string {
	let code = "";
	for (let i = 1; i <= count; i++) {
		code += `const value_${n}_${i} = compute(${i}, "section ${n}");\n`;
	}
	return code;
}

// A long Markdown reply in pieces, each with a token that shows it arrived;
// pieces end inside headings, paragraphs and code blocks.
function markdownPieces(sections: number): { text: string; token: string }[] {
	const pieces: { text: string; token: string }[] = [];
	for (let n = 1; n <= sections; n++) {
		pieces.push({ text: `## Section ${n}\n\n`, token: `Section ${n}` });
		pieces.push({ text: `${paragraph(n)}\n\n`, token: `Paragraph ${n}` });
		pieces.push({
			text: `\`\`\`ts\n${codeLines(n, 4)}`,
			token: `value_${n}_4`,
		});
		pieces.push({
			text: `${codeLines(n + 100, 4)}\`\`\`\n\n`,
			token: `value_${n + 100}_4`,
		});
		pieces.push({
			text: `- item ${n}a\n- item ${n}b\n\n`,
			token: `item ${n}b`,
		});
	}
	return pieces;
}

test("stays at the end of a streaming Markdown reply", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Write a long answer");
	const main = mainThread(page);
	const message = assistantMessages(page);

	for (const piece of markdownPieces(6)) {
		await reply.send(piece.text);
		await expect(message).toContainText(piece.token);
		await expectAtEnd(main);
	}
	// Code highlighting is loaded after the text first shows.
	await expect(message.locator("pre.shiki span[style]").first()).toBeVisible();
	await expectAtEnd(main);
	await reply.finish();
	await expect(message).toHaveAttribute("aria-busy", "false");
	await expectAtEnd(main);
});

test("follows content that grows after it is rendered", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Draw a diagram");
	const main = mainThread(page);
	const message = assistantMessages(page);

	await reply.send(`${paragraph(1)}\n\n${paragraph(2)}\n\n${paragraph(3)}\n\n`);
	await expect(message).toContainText("Paragraph 3");
	// Hold the scripts that draw diagrams, which load with the first one.
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(/\/assets\/[^/]+\.js$/, async (route) => {
		await released;
		await route.continue();
	});
	const chain = Array.from({ length: 8 }, (_, i) => `  n${i} --> n${i + 1}\n`);
	await reply.send(
		`\`\`\`mermaid\nflowchart TD\n${chain.join("")}\`\`\`\n\n${paragraph(4)}\n\n`,
	);
	await expect(message).toContainText("Paragraph 4");
	await expect(message.getByText("Drawing the diagram…")).toBeVisible();
	await expectAtEnd(main);
	const heightBefore = await main.evaluate((element) => element.scrollHeight);

	// The diagram's height arrives with no new text.
	release();
	await expect(message.locator("[data-mermaid-diagram] svg")).toBeAttached();
	expect(
		await main.evaluate((element) => element.scrollHeight),
	).toBeGreaterThan(heightBefore + 200);
	await expectAtEnd(main);
	await reply.send(paragraph(5));
	await expect(message).toContainText("Paragraph 5");
	await expectAtEnd(main);
	await reply.finish();
});

// Once finished, a reply is rendered again with the positions of its source.
for (const where of ["at its end", "scrolled up"] as const) {
	test(`shows a long reply the same when it finishes, ${where}`, async ({
		page,
		llm,
	}) => {
		const reply = llm.replyStream();
		llm.title("Long answers");
		await page.goto("/");
		await send(page, "Write a long answer");
		const main = mainThread(page);
		const message = assistantMessages(page);
		for (let n = 1; n <= 8; n++) {
			await reply.send(
				`## Section ${n}\n\n${paragraph(n)} with \\(x_${n}^2\\) in **it**.\n\n$$\n\\sum_{k=1}^{n} \\frac{x_k}{${n}}\n$$\n\n\`\`\`ts\n${codeLines(n, 4)}\`\`\`\n\n`,
			);
			await expect(message).toContainText(`value_${n}_4`);
		}
		const highlighted = message.locator("pre.shiki:has(span[style])");
		await expect(highlighted).toHaveCount(8);
		await expect(message.locator(".katex-display")).toHaveCount(8);
		await page.evaluate(() => document.fonts.ready);
		await expectAtEnd(main);
		if (where === "scrolled up") {
			const bottom = await settledScrollTop(main);
			await wheel(page, main, -600);
			await expect
				.poll(() => settledScrollTop(main))
				.toBeLessThan(bottom - 100);
		}

		const stopRecording = await recordFrames(
			page,
			"article[aria-label='Assistant message'] [data-message-text]",
			{ count: ".katex, pre.shiki span[style]" },
		);
		await reply.finish();
		await expect(message).toHaveAttribute("aria-busy", "false");
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Long answers",
		);
		await expect(message.locator("[data-source-leaf]").first()).toBeAttached();
		const frames = await stopRecording();
		const [first] = frames;
		if (first === undefined) throw new Error("No frames");
		expect(first.count).toBeGreaterThan(50);
		for (const frame of frames) {
			expect(frame.text).toBe(first.text);
			expect(frame.count).toBe(first.count);
			expect(Math.abs(frame.height - first.height)).toBeLessThanOrEqual(1);
		}
		// Following the end, the text moves once, as the row below it goes.
		const tops = frames.map((frame) => frame.top);
		expect(
			tops.filter((top, i) => i > 0 && top !== tops[i - 1]).length,
		).toBeLessThanOrEqual(where === "scrolled up" ? 0 : 1);
	});
}

test("stops following when scrolled up and follows again at the end", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Write a long answer");
	const main = mainThread(page);
	const message = assistantMessages(page);

	for (let n = 1; n <= 6; n++) await reply.send(`${paragraph(n)}\n\n`);
	await expect(message).toContainText("Paragraph 6");
	await expectAtEnd(main);

	const bottom = await settledScrollTop(main);
	await wheel(page, main, -400);
	await expect.poll(() => settledScrollTop(main)).toBeLessThan(bottom - 100);
	const top = await settledScrollTop(main);

	await reply.send(`${paragraph(7)}\n\n${paragraph(8)}\n\n`);
	await expect(message).toContainText("Paragraph 8");
	expect(await settledScrollTop(main)).toBe(top);
	expect(await distanceFromEnd(main)).toBeGreaterThan(100);

	await wheel(page, main, 5000);
	await expectAtEnd(main);
	await reply.send(`${paragraph(9)}\n\n${paragraph(10)}\n\n`);
	await expect(message).toContainText("Paragraph 10");
	await expectAtEnd(main);
	await reply.finish();
});

test("leaves a part opened by hand where it is at the end of the thread", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Long" });
	llm.reply(Array.from({ length: 8 }, (_, i) => paragraph(i + 1)).join("\n\n"));
	await sendMessage(api, conversation.id, null, "Write a long answer");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const main = mainThread(page);
	await expect(assistantMessages(page)).toContainText("Paragraph 8");

	const reply = llm.replyStream();
	await send(page, "Think it over");
	const message = assistantMessages(page).last();
	await reply.reasoning(
		Array.from({ length: 20 }, (_, i) => `Thought ${i + 1}.`).join("\n\n"),
	);
	await reply.send("Short answer.");
	await expect(message).toContainText("Short answer.");
	await reply.finish();
	await expect(message).toHaveAttribute("aria-busy", "false");
	const trigger = message.getByRole("button", { name: /^Reasoning/ });
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	await expectAtEnd(main);
	await expect(trigger).toBeInViewport();

	const topOf = async () => {
		const box = await trigger.boundingBox();
		if (box === null) throw new Error("Not visible");
		return box.y;
	};
	const before = await topOf();
	await trigger.click();
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	await expect(message.getByText("Thought 1.", { exact: true })).toBeVisible();
	await settledScrollTop(main);
	expect(Math.abs((await topOf()) - before)).toBeLessThanOrEqual(2);
	expect(await distanceFromEnd(main)).toBeGreaterThan(100);
});

test("keeps the reply's last row between its text and the composer while following", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Write a long answer");
	const main = mainThread(page);
	const message = assistantMessages(page);
	const copy = message.getByRole("button", { name: "Copy", exact: true });
	const boxOf = async (locator: Locator) => {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not visible");
		return { top: box.y, bottom: box.y + box.height };
	};
	const expectAboveComposer = async () => {
		await expect(copy).toBeInViewport({ ratio: 1 });
		expect((await boxOf(copy)).bottom).toBeLessThanOrEqual(
			(await boxOf(composer(page))).top,
		);
	};

	await reply.send(`${paragraph(1)}\n\n`);
	await expect(message).toContainText("Paragraph 1 ");
	const stopRecording = await recordFrames(
		page,
		"section[aria-label='Main thread']",
	);
	for (let n = 2; n <= 12; n++) {
		await reply.send(`${paragraph(n)}\n\n`);
		await expect(message).toContainText(`Paragraph ${n} `);
		await expectAtEnd(main);
		// The end of the text is not under the row.
		await expectAboveComposer();
		expect(
			(await boxOf(message.locator("[data-message-text]"))).bottom,
		).toBeLessThanOrEqual((await boxOf(copy)).top);
	}
	// The thread only ever moved down.
	const tops = (await stopRecording()).map((frame) => frame.scrollTop);
	expect(tops.at(-1)).toBeGreaterThan(500);
	expect(tops).toEqual(tops.toSorted((a, b) => a - b));

	// Stuck above the composer once scrolled up, where new text moves nothing.
	await wheel(page, main, -400);
	await expect.poll(() => distanceFromEnd(main)).toBeGreaterThan(100);
	const top = await settledScrollTop(main);
	const row = await boxOf(copy);
	await expectAboveComposer();
	await reply.send(`${paragraph(13)}\n\n`);
	await expect(message).toContainText("Paragraph 13 ");
	expect(await settledScrollTop(main)).toBe(top);
	expect(await boxOf(copy)).toEqual(row);
	await reply.finish();
	await expect(message).toHaveAttribute("aria-busy", "false");
	expect(await settledScrollTop(main)).toBe(top);
	await expectAboveComposer();
});

test.describe("a finished reply with a tool call", () => {
	useServerConfig((llmURL) => {
		const config = e2eConfig(llmURL);
		return {
			...config,
			presets: config.presets.map((preset) => ({
				...preset,
				settings: { ...preset.settings, tools: { web_fetch: {} } },
			})),
		};
	});

	test("leaves the parts opened at the end of the thread where they are", async ({
		page,
		api,
		llm,
		site,
	}) => {
		site.page(
			"/long",
			Array.from({ length: 60 }, (_, i) => `Fetched line ${i + 1}`).join("\n"),
			"text/plain",
		);
		const conversation = await createConversation(api, { title: "Tools" });
		llm.replyToolCalls(
			[{ name: "web_fetch", arguments: { url: site.url("/long") } }],
			{
				reasoning: Array.from({ length: 6 }, (_, i) => `Thought ${i}.`).join(
					"\n\n",
				),
			},
		);
		llm.reply(
			Array.from({ length: 8 }, (_, i) => paragraph(i + 1)).join("\n\n"),
		);
		await sendMessage(api, conversation.id, null, "Read the page");
		const saved = await waitForConversation(
			api,
			conversation.id,
			(c) => c.messages.length === 2,
		);
		const replyId = saved.messages.at(-1)?.id ?? "";
		llm.replyToolCalls(
			[{ name: "web_fetch", arguments: { url: site.url("/long") } }],
			{ reasoning: "Thinking again." },
		);
		llm.reply("Short answer.");
		await sendMessage(api, conversation.id, replyId, "Read it again");
		await waitForConversation(
			api,
			conversation.id,
			(c) => c.messages.length === 4,
		);

		await page.goto(`/c/${conversation.id}`);
		const main = mainThread(page);
		const message = assistantMessages(page).last();
		await expect(message.getByText("Short answer.")).toBeVisible();
		await expectAtEnd(main);

		// Opens the trigger at the end of the thread and checks that it is
		// where it was once `content` is shown below it.
		const openInPlace = async (trigger: Locator, content: Locator) => {
			await expect(trigger).toBeInViewport({ ratio: 1 });
			await expect(trigger).toHaveAttribute("aria-expanded", "false");
			const before = await trigger.boundingBox();
			await trigger.click();
			await expect(content).toBeVisible();
			await settledScrollTop(main);
			const after = await trigger.boundingBox();
			if (before === null || after === null) throw new Error("Not visible");
			expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
			expect(await distanceFromEnd(main)).toBeGreaterThan(20);
		};
		await openInPlace(
			message.getByRole("button", { name: /^Reasoning · / }),
			message.getByText("Thinking again."),
		);
		await wheel(page, main, 5000);
		await expectAtEnd(main);
		await openInPlace(
			message.getByRole("button", { name: /^web_fetch / }),
			message.getByText("Fetched line 1", { exact: false }).first(),
		);
	});
});

async function visibleBox(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("Not visible");
	return box;
}

// Opens an aside with a finished reply.
async function openAsideReply(
	page: Page,
	api: ApiClient,
	llm: FakeLlm,
	text: string,
) {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply("Main answer with a quoted part.");
	const posted = await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id);
	llm.reply(text);
	const aside = await sendAside(
		api,
		conversation.id,
		postedMessage(posted, "assistant").id,
		"quoted part",
		"Tell me more",
	);
	await waitForConversation(api, conversation.id);
	await page.goto(
		`/c/${conversation.id}?aside=${postedMessage(aside, "assistant").id}`,
	);
	await expect(asideAssistantMessages(page)).toBeVisible();
}

// Streams a long reply in the aside pane, checking that the pane stays at
// its end.
async function followInAside(page: Page, api: ApiClient, llm: FakeLlm) {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply("Main answer with a quoted part.");
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const replyId = postedMessage(posted, "assistant").id;
	await waitForConversation(api, conversation.id);
	const reply = llm.replyStream();
	const aside = await sendAside(
		api,
		conversation.id,
		replyId,
		"quoted part",
		"Tell me more",
	);
	const asideReplyId = postedMessage(aside, "assistant").id;
	await page.goto(`/c/${conversation.id}?aside=${asideReplyId}`);
	const pane = asidePane(page);
	const message = asideAssistantMessages(page);
	await expect(message).toBeVisible();

	for (const piece of markdownPieces(4)) {
		await reply.send(piece.text);
		await expect(message).toContainText(piece.token);
		await expectAtEnd(pane);
	}
	expect(await pane.evaluate((e) => e.scrollTop)).toBeGreaterThan(500);
	await reply.finish();
	await expect(message).toHaveAttribute("aria-busy", "false");
	await expectAtEnd(pane);
}

test("follows the replies streaming on the main thread and in the aside each on its own", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply("Main answer with a quoted part.");
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const replyId = postedMessage(posted, "assistant").id;
	await waitForConversation(api, conversation.id);
	const asideStream = llm.replyStream();
	const aside = await sendAside(
		api,
		conversation.id,
		replyId,
		"quoted part",
		"Tell me more",
	);
	await asideStream.request;
	await page.goto(
		`/c/${conversation.id}?aside=${postedMessage(aside, "assistant").id}`,
	);
	const mainStream = llm.replyStream();
	await send(page, "Write a long answer");
	await mainStream.request;
	const main = mainThread(page);
	const pane = asidePane(page);
	const mainReply = assistantMessages(page).last();
	const asideReply = asideAssistantMessages(page);

	const pieces = markdownPieces(4);
	for (const piece of pieces) {
		await mainStream.send(piece.text);
		await asideStream.send(piece.text);
		await expect(mainReply).toContainText(piece.token);
		await expect(asideReply).toContainText(piece.token);
		await expectAtEnd(main);
		await expectAtEnd(pane);
	}

	// Scrolling one thread up leaves the other following.
	const scrollUpWhileOtherFollows = async (
		up: Locator,
		other: Locator,
		n: number,
	) => {
		const bottom = await settledScrollTop(up);
		expect(bottom).toBeGreaterThan(500);
		await wheel(page, up, -400);
		await expect.poll(() => settledScrollTop(up)).toBeLessThan(bottom - 100);
		const top = await settledScrollTop(up);
		await mainStream.send(`${paragraph(n)}\n\n`);
		await asideStream.send(`${paragraph(n)}\n\n`);
		await expect(mainReply).toContainText(`Paragraph ${n} `);
		await expect(asideReply).toContainText(`Paragraph ${n} `);
		await expectAtEnd(other);
		expect(await settledScrollTop(up)).toBe(top);
		await wheel(page, up, 5000);
		await expectAtEnd(up);
	};
	await scrollUpWhileOtherFollows(pane, main, 21);
	await scrollUpWhileOtherFollows(main, pane, 22);

	await asideStream.finish();
	await expect(asideReply).toHaveAttribute("aria-busy", "false");
	await mainStream.send(`${paragraph(23)}\n\n`);
	await expect(mainReply).toContainText("Paragraph 23 ");
	await expectAtEnd(main);
	await expectAtEnd(pane);
	await mainStream.finish();
	await expect(mainReply).toHaveAttribute("aria-busy", "false");
	await expectAtEnd(main);
});

test("stays at the end of a reply streaming in the aside pane", async ({
	page,
	api,
	llm,
}) => {
	await followInAside(page, api, llm);
	await expect(
		page.getByRole("complementary", { name: "Aside" }),
	).toBeVisible();
});

for (const [place, replyOf] of [
	["the main thread", assistantMessages],
	["the aside itself", asideAssistantMessages],
] as const) {
	test(`shows the end of an aside sent from ${place} in place of one scrolled up`, async ({
		page,
		api,
		llm,
	}) => {
		const lines = (prefix: string) =>
			Array.from({ length: 40 }, (_, i) => `${prefix} line ${i + 1}.`);
		const conversation = await createConversation(api, { title: "Asides" });
		llm.reply(lines("Main").join("\n\n"));
		const posted = await sendMessage(api, conversation.id, null, "Question");
		await waitForConversation(api, conversation.id);
		llm.reply(lines("Aside").join("\n\n"));
		const aside = await sendAside(
			api,
			conversation.id,
			postedMessage(posted, "assistant").id,
			"Main line 40.",
			"Tell me more",
		);
		await waitForConversation(api, conversation.id);
		await page.goto(
			`/c/${conversation.id}?aside=${postedMessage(aside, "assistant").id}`,
		);
		const pane = asidePane(page);
		await expect(asideAssistantMessages(page)).toContainText("line 40.");
		await expectAtEnd(pane);
		await wheel(page, pane, -10_000);
		await expect.poll(() => pane.evaluate((e) => e.scrollTop)).toBe(0);

		// Together with the question, higher than the pane.
		await replyOf(page).evaluate((element) => {
			const paragraphs = element.querySelectorAll("p");
			const first = paragraphs[0];
			const last = paragraphs[29];
			if (first === undefined || last === undefined) {
				throw new Error("Not rendered");
			}
			document
				.getSelection()
				?.setBaseAndExtent(first, 0, last, last.childNodes.length);
		});
		await askButton(page).click();
		const stream = llm.replyStream();
		await askDialog(page).getByRole("button", { name: "Send" }).click();
		await stream.request;
		const reply = asideAssistantMessages(page);
		for (const part of ["First", "Second"]) {
			await stream.send(`${lines(part).join("\n\n")}\n\n`);
			await expect(reply).toContainText(`${part} line 40.`);
			await expectAtEnd(pane);
			await expect(reply.getByText(`${part} line 40.`)).toBeInViewport();
		}

		// Scrolled up in the new aside, it is left there.
		await wheel(page, pane, -300);
		await expect.poll(() => distanceFromEnd(pane)).toBeGreaterThan(200);
		const top = await settledScrollTop(pane);
		await stream.send("Last line.");
		await expect(reply).toContainText("Last line.");
		expect(await settledScrollTop(pane)).toBe(top);
		await stream.finish();
		await expect(reply).toHaveAttribute("aria-busy", "false");
	});
}

// 40 paragraphs, together higher than the aside pane.
function lines(prefix: string): string {
	return Array.from({ length: 40 }, (_, i) => `${prefix} line ${i + 1}.`).join(
		"\n\n",
	);
}

test.describe("another aside opened in place of one scrolled up", () => {
	// Two asides of the main reply and one nested in the first, each a question
	// and a reply.
	async function seedAsides(api: ApiClient) {
		return importConversation(api, {
			title: "Asides",
			activeLeafKey: "main",
			messages: [
				{ key: "question", role: "user", content: "Question" },
				{
					key: "main",
					role: "assistant",
					content: "About the first part, the second part and the third part.",
				},
				{
					key: "first-question",
					role: "user",
					content: "Tell me more",
					aside: { quote: "first part" },
				},
				{ key: "first", role: "assistant", content: lines("First") },
				{
					key: "nested-question",
					role: "user",
					content: "Which?",
					aside: { quote: "First line 3" },
				},
				{ key: "nested", role: "assistant", content: lines("Nested") },
				{
					key: "second-question",
					parentKey: "main",
					role: "user",
					content: "And this?",
					aside: { quote: "second part" },
				},
				{ key: "second", role: "assistant", content: lines("Second") },
			],
		});
	}

	async function openFirst(
		page: Page,
		{ conversationId, messageIds }: Awaited<ReturnType<typeof seedAsides>>,
	) {
		await page.goto(`/c/${conversationId}?aside=${messageIds.first}`);
		await expectShownAtEnd(page, "First");
	}

	async function expectShownAtEnd(page: Page, prefix: string) {
		await expect(asideAssistantMessages(page)).toHaveCount(1);
		const last = asideAssistantMessages(page).getByText(`${prefix} line 40.`);
		await expect(last).toBeInViewport();
		await expectAtEnd(asidePane(page));
	}

	async function scrollToStart(page: Page) {
		const pane = asidePane(page);
		await wheel(page, pane, -10_000);
		await expect.poll(() => settledScrollTop(pane)).toBe(0);
	}

	const mark = (scope: Locator, quote: string) =>
		scope.getByRole("button", { name: `Aside: ${quote}` });

	test("is shown from its end with the marks, the history and the way back to the outer aside", async ({
		page,
		api,
	}) => {
		await openFirst(page, await seedAsides(api));
		await scrollToStart(page);

		await test.step("a mark on the main thread", async () => {
			await mark(mainThread(page), "second part").click();
			await expectShownAtEnd(page, "Second");
		});
		await test.step("back in the history", async () => {
			await scrollToStart(page);
			await page.goBack();
			await expectShownAtEnd(page, "First");
		});
		await test.step("forward in the history", async () => {
			await scrollToStart(page);
			await page.goForward();
			await expectShownAtEnd(page, "Second");
		});
		await page.goBack();
		await expectShownAtEnd(page, "First");
		await test.step("a mark in the aside", async () => {
			await scrollToStart(page);
			await mark(asidePane(page), "First line 3").click();
			await expectShownAtEnd(page, "Nested");
		});
		await test.step("back to the outer aside", async () => {
			await scrollToStart(page);
			await asidePane(page)
				.getByRole("button", { name: "Back to the outer aside" })
				.click();
			await expectShownAtEnd(page, "First");
		});
	});

	test("is shown from its end with the link of the toast that tells of it", async ({
		page,
		api,
		llm,
	}) => {
		await openFirst(page, await seedAsides(api));
		await assistantMessages(page)
			.first()
			.evaluate((element) => {
				const text = element.querySelector("p");
				if (text === null) throw new Error("Not rendered");
				document.getSelection()?.selectAllChildren(text);
			});
		await askButton(page).click();
		const answer = Promise.withResolvers<void>();
		await page.route("**/api/conversations/*/messages", async (route) => {
			const response = await route.fetch();
			await answer.promise;
			await route.fulfill({ response });
		});
		llm.reply(lines("Asked"));
		const send = askDialog(page).getByRole("button", { name: "Send" });
		await send.click();
		await expect(send).toBeDisabled();
		await askDialog(page).getByRole("button", { name: "Close" }).click();
		await expect(askDialog(page)).toHaveCount(0);
		await scrollToStart(page);
		answer.resolve();
		await page.getByRole("link", { name: "Open", exact: true }).click();
		await expectShownAtEnd(page, "Asked");
	});

	test("is followed while its reply is generated, until scrolled up", async ({
		page,
		api,
		llm,
	}) => {
		const seeded = await seedAsides(api);
		const stream = llm.replyStream();
		await sendAside(
			api,
			seeded.conversationId,
			seeded.messageIds.main ?? "",
			"third part",
			// Higher than the pane before the text of the reply arrives.
			lines("Question"),
		);
		await stream.send(`${lines("Early")}\n\n`);
		await openFirst(page, seeded);
		await scrollToStart(page);

		await mark(mainThread(page), "third part").click();
		const pane = asidePane(page);
		const reply = asideAssistantMessages(page);
		await expectShownAtEnd(page, "Early");
		await stream.send(`${lines("Late")}\n\n`);
		await expectShownAtEnd(page, "Late");

		await wheel(page, pane, -300);
		await expect.poll(() => distanceFromEnd(pane)).toBeGreaterThan(200);
		const top = await settledScrollTop(pane);
		await stream.send("Last line.");
		await expect(reply).toContainText("Last line.");
		expect(await settledScrollTop(pane)).toBe(top);
		await stream.finish();
		await expect(reply).toHaveAttribute("aria-busy", "false");
	});
});

test("keeps the aside pane where it is when switching to another version in it", async ({
	page,
	api,
}) => {
	const aside = { quote: "a part" };
	const { conversationId, messageIds } = await importConversation(api, {
		title: "Versions",
		activeLeafKey: "main",
		messages: [
			{ key: "question", role: "user", content: "Question" },
			{ key: "main", role: "assistant", content: "About a part." },
			{ key: "old", role: "user", content: "Old question", aside },
			{ key: "old-reply", role: "assistant", content: lines("Old") },
			{
				key: "new",
				parentKey: "main",
				role: "user",
				content: "New question",
				aside,
			},
			{ key: "first-reply", role: "assistant", content: lines("First") },
			{
				key: "second-reply",
				parentKey: "new",
				role: "assistant",
				content: lines("Second"),
			},
		],
	});
	await page.goto(`/c/${conversationId}?aside=${messageIds["second-reply"]}`);
	const pane = asidePane(page);
	const reply = asideAssistantMessages(page);
	await expect(reply).toContainText("Second line 40.");
	await expectAtEnd(pane);
	await wheel(page, pane, -10_000);
	await expect.poll(() => settledScrollTop(pane)).toBe(0);
	// The buttons of the question are still in view.
	await wheel(page, pane, 40);
	await expect.poll(() => settledScrollTop(pane)).toBe(40);

	const previous = { name: "Previous version" };
	await reply.getByRole("button", previous).click();
	await expect(reply).toContainText("First line 40.");
	expect(await settledScrollTop(pane)).toBe(40);

	const question = asideUserMessages(page);
	await question.getByRole("button", previous).click();
	await expect(question).toContainText("Old question");
	await expect(reply).toContainText("Old line 40.");
	expect(await settledScrollTop(pane)).toBe(40);

	// The mark opens the newest version.
	await mainThread(page).getByRole("button", { name: "Aside: a part" }).click();
	await expect(question).toContainText("New question");
	await expectAtEnd(pane);
});

test.describe("on a narrow screen", () => {
	test.use({ viewport: { width: 600, height: 900 } });

	test("stays at the end of a reply streaming in the aside's sheet", async ({
		page,
		api,
		llm,
	}) => {
		await followInAside(page, api, llm);
		await expect(
			page.getByRole("dialog", { name: "Aside", exact: true }),
		).toBeVisible();
	});

	test("keeps the header of the aside's sheet in view down to the end", async ({
		page,
		api,
		llm,
	}) => {
		const paragraphs = Array.from({ length: 60 }, (_, i) => paragraph(i + 1));
		await openAsideReply(page, api, llm, paragraphs.join("\n\n"));
		const pane = asidePane(page);
		const header = pane.locator("header");
		const message = asideAssistantMessages(page);
		await expect(message).toContainText("Paragraph 60 ");
		await animationsFinished(pane);
		await expectAtEnd(pane);
		expect(await pane.evaluate((e) => e.scrollTop)).toBeGreaterThan(2000);
		expect((await visibleBox(header)).y).toBe(0);
		const form = await visibleBox(pane.locator("form"));
		expect(form.y + form.height).toBeLessThanOrEqual(900);

		await pane.evaluate((e) => e.scrollTo({ top: e.scrollHeight / 2 }));
		expect((await visibleBox(header)).y).toBe(0);

		await pane.evaluate((e) => e.scrollTo({ top: e.scrollHeight }));
		await expectAtEnd(pane);
		await pane.getByRole("button", { name: "Close aside" }).click();
		await expect(pane).toHaveCount(0);
	});

	test("puts the composer at the bottom of the aside's sheet under a short reply", async ({
		page,
		api,
		llm,
	}) => {
		await openAsideReply(page, api, llm, "A short answer.");
		const pane = asidePane(page);
		await expect(asideAssistantMessages(page)).toContainText("A short answer.");
		await animationsFinished(pane);
		expect(await pane.evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0);
		expect((await visibleBox(pane.locator("header"))).y).toBe(0);
		// Only the padding of the composer's box is left below the form.
		const form = await visibleBox(pane.locator("form"));
		const below = 900 - (form.y + form.height);
		expect(below).toBeGreaterThanOrEqual(0);
		expect(below).toBeLessThan(40);
	});
});
