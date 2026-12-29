import type { Locator, Page } from "@playwright/test";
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
import {
	clearSelection,
	dragSelect,
	nextFrames,
	textPoint,
} from "../src/selection.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asideDraftText,
	asideMessageBox,
	asidePane,
	asideUserMessages,
	askButton,
	assistantMessages,
	chooseRegenerate,
	mainThread,
	openGenerationDetails,
	send,
	sendInAside,
	userMessages,
} from "../src/ui.ts";

function paragraphs(prefix: string, count: number): string {
	return Array.from(
		{ length: count },
		(_, i) => `${prefix} paragraph ${i + 1} with enough words to fill a line.`,
	).join("\n\n");
}

// A conversation with "Question" answered by `reply` and an aside about
// `quote` in it answered by `asideReply`.
async function seedAside(
	api: ApiClient,
	llm: FakeLlm,
	{
		reply = "Main answer with a quoted part.",
		quote = "quoted part",
		asideReply = "Aside answer with words to ask about.",
	}: { reply?: string; quote?: string; asideReply?: string } = {},
) {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply(reply);
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const replyId = postedMessage(posted, "assistant").id;
	await waitForConversation(api, conversation.id);
	llm.reply(asideReply);
	const aside = await sendAside(
		api,
		conversation.id,
		replyId,
		quote,
		"Tell me more",
	);
	const asideReplyId = postedMessage(aside, "assistant").id;
	await waitForConversation(api, conversation.id);
	return { conversation, replyId, asideReplyId };
}

// Opens the conversation with the aside through `asideId` in the pane, once
// the pane (a sheet on narrow screens) has finished sliding in.
async function openAside(page: Page, conversationId: string, asideId: string) {
	await page.goto(`/c/${conversationId}?aside=${asideId}`);
	await expect(asideAssistantMessages(page).last()).toHaveAttribute(
		"aria-busy",
		"false",
	);
	await animationsFinished(asidePane(page));
}

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("Not visible");
	return box;
}

function scrollTop(locator: Locator): Promise<number> {
	return locator.evaluate((element) => element.scrollTop);
}

// Scrolls `locator` with the mouse wheel, towards whichever end it is away
// from, and returns its new scroll position.
async function wheel(page: Page, locator: Locator): Promise<number> {
	const before = await scrollTop(locator);
	const box = await boxOf(locator);
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.wheel(0, before > 0 ? -300 : 300);
	await expect.poll(() => scrollTop(locator)).not.toBe(before);
	return scrollTop(locator);
}

test("puts the aside beside the main thread, each scrolling on its own", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, asideReplyId } = await seedAside(api, llm, {
		reply: paragraphs("Main", 30),
		quote: "Main paragraph 1 with",
		asideReply: paragraphs("Aside", 30),
	});
	await openAside(page, conversation.id, asideReplyId);
	const main = mainThread(page);
	const pane = asidePane(page);

	const mainBox = await boxOf(main);
	const paneBox = await boxOf(pane);
	expect(paneBox.x).toBeGreaterThanOrEqual(mainBox.x + mainBox.width - 1);
	expect(Math.abs(paneBox.width - mainBox.width)).toBeLessThanOrEqual(2);
	expect(paneBox.y).toBe(mainBox.y);

	const paneTop = await scrollTop(pane);
	await wheel(page, main);
	expect(await scrollTop(pane)).toBe(paneTop);

	const mainTop = await scrollTop(main);
	await wheel(page, pane);
	expect(await scrollTop(main)).toBe(mainTop);
});

test("keeps each thread where it is when sending on the other", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, replyId, asideReplyId } = await seedAside(api, llm);
	await openAside(page, conversation.id, asideReplyId);
	const asideUrl = page.url();

	llm.reply("Aside follow-up answer");
	await sendInAside(page, "Aside follow-up");
	const asideReplies = asideAssistantMessages(page);
	await expect(asideReplies).toHaveCount(2);
	await expect(
		asideReplies.nth(1).getByText("Aside follow-up answer"),
	).toBeVisible();
	await expect(asideReplies.nth(1)).toHaveAttribute("aria-busy", "false");
	await expect(assistantMessages(page)).toHaveCount(1);
	await expect(page).not.toHaveURL(asideUrl);
	await expect(page).toHaveURL(/[?&]aside=/);
	expect((await getConversation(api, conversation.id)).activeLeafId).toBe(
		replyId,
	);

	llm.reply("Main follow-up answer");
	await send(page, "Main follow-up");
	await expect(assistantMessages(page)).toHaveCount(2);
	await expect(
		assistantMessages(page).nth(1).getByText("Main follow-up answer"),
	).toBeVisible();
	await expect(asidePane(page)).toBeVisible();
	await expect(asideReplies).toHaveCount(2);
	await expect(asideUserMessages(page).nth(1)).toContainText("Aside follow-up");
	await expect(page).toHaveURL(/[?&]aside=/);
});

test("streams replies on the main thread and in the aside at the same time", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, asideReplyId } = await seedAside(api, llm);
	await openAside(page, conversation.id, asideReplyId);
	const mainReply = assistantMessages(page).nth(1);
	const asideReply = asideAssistantMessages(page).nth(1);

	const mainStream = llm.replyStream();
	await send(page, "Main question");
	await mainStream.request;
	await mainStream.send("Main part one,");
	await expect(mainReply.getByText("Main part one,")).toBeVisible();

	const asideStream = llm.replyStream();
	await sendInAside(page, "Aside question");
	await asideStream.request;
	await asideStream.send("Aside part one,");
	await expect(asideReply.getByText("Aside part one,")).toBeVisible();
	await expect(mainReply).toHaveAttribute("aria-busy", "true");
	await expect(asideReply).toHaveAttribute("aria-busy", "true");

	await mainStream.send(" main part two.");
	await asideStream.send(" aside part two.");
	await expect(
		mainReply.getByText("Main part one, main part two."),
	).toBeVisible();
	await expect(
		asideReply.getByText("Aside part one, aside part two."),
	).toBeVisible();

	await asideStream.finish();
	await expect(asideReply).toHaveAttribute("aria-busy", "false");
	await expect(mainReply).toHaveAttribute("aria-busy", "true");
	await mainStream.send(" Done.");
	await expect(
		mainReply.getByText("Main part one, main part two. Done."),
	).toBeVisible();
	await mainStream.finish();
	await expect(mainReply).toHaveAttribute("aria-busy", "false");
	await expect(
		asideReply.getByText("Aside part one, aside part two."),
	).toBeVisible();
	await waitForConversation(api, conversation.id);
});

test("scrolls to the quoted reply from the heading and goes back from a nested aside", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, replyId, asideReplyId } = await seedAside(api, llm, {
		reply: "Source reply with the quoted words.",
		quote: "the quoted words",
		asideReply: "Outer aside answer about a nested topic.",
	});
	let parentId = replyId;
	for (let i = 1; i <= 3; i++) {
		llm.reply(paragraphs(`Later ${i}`, 12));
		const posted = await sendMessage(
			api,
			conversation.id,
			parentId,
			`Later question ${i}`,
		);
		parentId = postedMessage(posted, "assistant").id;
		await waitForConversation(api, conversation.id);
	}
	llm.reply("Nested answer");
	const nested = await sendAside(
		api,
		conversation.id,
		asideReplyId,
		"nested topic",
		"And this?",
	);
	await waitForConversation(api, conversation.id);

	await openAside(page, conversation.id, postedMessage(nested, "assistant").id);
	await expect(
		asideAssistantMessages(page).getByText("Nested answer"),
	).toBeVisible();
	const source = assistantMessages(page).first();
	await expect(source).not.toBeInViewport();

	await asidePane(page)
		.getByRole("button", { name: "Back to the outer aside" })
		.click();
	await expect(
		asideAssistantMessages(page).getByText("Outer aside answer"),
	).toBeVisible();
	await expect(asideAssistantMessages(page)).toHaveCount(1);
	await expect(
		asidePane(page).getByRole("button", { name: "Back to the outer aside" }),
	).toHaveCount(0);

	await asidePane(page)
		.getByRole("button", { name: "the quoted words", exact: true })
		.click();
	await expect(source).toBeInViewport();
});

test("keeps the text and files of a new aside when the width changes", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply("Main answer with a quoted part.");
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	await dragSelect(page, assistantMessages(page).first(), "quoted", "part.");
	await askButton(page).click();
	const box = asideMessageBox(page);
	await expect(box).toBeFocused();
	await box.fill("What is");
	await asidePane(page)
		.getByLabel("Files to attach")
		.setInputFiles({
			name: "notes.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("My notes"),
		});
	const files = asidePane(page).getByRole("list", {
		name: "Attachments to send",
	});
	await expect(files).toContainText("notes.txt");

	const wide = page.viewportSize();
	if (wide === null) throw new Error("No viewport");
	await page.setViewportSize({ width: 800, height: wide.height });
	await expect(
		page.getByRole("dialog", { name: "Aside", exact: true }),
	).toBeVisible();
	await expect(box).toHaveValue("What is");
	await expect(files).toContainText("notes.txt");
	await expect(box).toBeFocused();
	await page.keyboard.type(" this?");

	await page.setViewportSize(wide);
	await expect(
		page.getByRole("complementary", { name: "Aside" }),
	).toBeVisible();
	await expect(box).toHaveValue("What is this?");
	await expect(files).toContainText("notes.txt");
	await expect(box).toBeFocused();

	llm.reply("Aside answer");
	await asidePane(page).getByRole("button", { name: "Send" }).click();
	await expect(
		asideAssistantMessages(page).getByText("Aside answer"),
	).toBeVisible();
	await expect(asideUserMessages(page).first()).toContainText("What is this?");
	await expect(asideUserMessages(page).first()).toContainText("notes.txt");
	await expect(box).toHaveValue("");
	await expect(files).toHaveCount(0);
});

// Only a new aside's composer takes the focus when it is shown (see above).
test("does not focus the composer of an existing aside again when the width changes", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, asideReplyId } = await seedAside(api, llm);
	await openAside(page, conversation.id, asideReplyId);
	const wide = page.viewportSize();
	if (wide === null) throw new Error("No viewport");
	const box = asideMessageBox(page);
	await box.click();
	await page.keyboard.type("Half a question");
	await expect(box).toBeFocused();

	await page.setViewportSize({ width: 800, height: wide.height });
	await expect(
		page.getByRole("dialog", { name: "Aside", exact: true }),
	).toBeVisible();
	await animationsFinished(asidePane(page));
	await expect(box).toHaveValue("Half a question");
	await expect(box).not.toBeFocused();

	await box.focus();
	await page.setViewportSize(wide);
	await expect(
		page.getByRole("complementary", { name: "Aside" }),
	).toBeVisible();
	await nextFrames(page);
	await expect(box).toHaveValue("Half a question");
	await expect(box).not.toBeFocused();
});

test("shows an aside's branch on the main thread when its message is opened from the generations", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, asideReplyId } = await seedAside(api, llm);
	const expectOnMain = async () => {
		await expect(page).toHaveURL(`/c/${conversation.id}?m=${asideReplyId}`);
		await expect(userMessages(page)).toContainText([
			"Question",
			"Tell me more",
		]);
		await expect(assistantMessages(page)).toContainText([
			"Main answer with a quoted part.",
			"Aside answer with words to ask about.",
		]);
		await expect(assistantMessages(page).last()).toBeInViewport();
		await expect(asidePane(page)).toHaveCount(0);
	};

	await page.goto(`/generations?conversationId=${conversation.id}`);
	const row = page
		.getByRole("row")
		.filter({ hasText: "Aside answer with words" });
	await row.getByRole("button", { name: "Asides" }).click();
	await page.getByRole("menuitem", { name: "Open conversation" }).click();
	await expectOnMain();

	await page.goBack();
	await row.getByRole("cell").nth(1).click();
	await page.getByRole("link", { name: "Open message" }).click();
	await expectOnMain();
});

test.describe("on a narrow screen", () => {
	test.use({ viewport: { width: 800, height: 900 } });

	function sheet(page: Page): Locator {
		return page.getByRole("dialog", { name: "Aside", exact: true });
	}

	// Records on <html> whether the sheet has been closed or replaced.
	async function recordSheetClosing(page: Page) {
		await sheet(page).evaluate((element) => {
			const root = element.ownerDocument.documentElement;
			root.dataset.sheetClosed = "false";
			new MutationObserver(() => {
				if (
					!element.isConnected ||
					element.getAttribute("data-state") === "closed"
				) {
					root.dataset.sheetClosed = "true";
				}
			}).observe(element.ownerDocument.body, {
				subtree: true,
				childList: true,
				attributes: true,
			});
		});
	}

	async function expectSheetKept(page: Page) {
		await expect(page.locator("html")).toHaveAttribute(
			"data-sheet-closed",
			"false",
		);
	}

	function question(page: Page): Locator {
		return page.getByRole("dialog", { name: "Discard unsaved changes?" });
	}

	// The middle of what the sheet leaves uncovered at its left.
	async function backdropPoint(page: Page) {
		const box = await boxOf(
			// Hidden from the accessibility tree while a menu is open.
			page.getByRole("dialog", {
				name: "Aside",
				exact: true,
				includeHidden: true,
			}),
		);
		return { x: box.x / 2, y: box.height / 2 };
	}

	async function clickBackdrop(page: Page) {
		const { x, y } = await backdropPoint(page);
		await page.mouse.click(x, y);
		await nextFrames(page);
	}

	test("shows the aside in a sheet that its close button and a click on the backdrop close", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, asideReplyId } = await seedAside(api, llm, {
			reply: `${paragraphs("Main", 30)}\n\nA quoted part.`,
		});
		await page.goto(`/c/${conversation.id}`);
		const reply = assistantMessages(page).first();
		// Rendered as Markdown, with the question at the top.
		await expect(
			reply.getByRole("paragraph").filter({ hasText: "A quoted part." }),
		).toBeAttached();
		await expect(userMessages(page).first()).toBeInViewport();
		await nextFrames(page);
		const main = page.locator("section[aria-label='Main thread']");
		await main.evaluate((element) => {
			element.scrollTop += 300;
		});
		await nextFrames(page);
		const top = await scrollTop(main);
		expect(top).toBeGreaterThanOrEqual(300);
		const open = async () => {
			await reply.getByRole("button", { name: "1 aside" }).click();
			await page.getByRole("menuitem", { name: /quoted part/ }).click();
			await expect(sheet(page)).toBeVisible();
			await animationsFinished(sheet(page));
		};
		const expectClosed = async () => {
			await expect(sheet(page)).toHaveCount(0);
			await expect(question(page)).toHaveCount(0);
			await expect(page).not.toHaveURL(/[?&]aside=/);
			await expect(assistantMessages(page)).toHaveCount(1);
			expect(await scrollTop(main)).toBe(top);
		};

		await open();
		await expect(page).toHaveURL(new RegExp(`[?&]aside=${asideReplyId}`));
		await expect(
			page.getByRole("complementary", { name: "Aside" }),
		).toHaveCount(0);
		// Over the main thread (hidden from the accessibility tree meanwhile).
		const mainBox = await boxOf(main);
		const sheetBox = await boxOf(sheet(page));
		expect(sheetBox.x).toBeLessThan(mainBox.x + mainBox.width);
		expect(sheetBox.x + sheetBox.width).toBeGreaterThan(mainBox.x);
		await recordSheetClosing(page);
		await asideMessageBox(page).fill("Unsent question");
		await page.keyboard.press("Escape");
		await nextFrames(page);
		await expect(sheet(page)).toBeVisible();
		await expectSheetKept(page);

		// What is typed in an existing aside is kept, so it is not asked about.
		await clickBackdrop(page);
		await expectClosed();

		await open();
		await expect(asideMessageBox(page)).toHaveValue("Unsent question");
		await sheet(page).getByRole("button", { name: "Close aside" }).click();
		await expectClosed();
	});

	test("asks before a click on the backdrop discards a new aside or an edit", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, asideReplyId } = await seedAside(api, llm);
		await page.goto(`/c/${conversation.id}`);
		const ask = async () => {
			await dragSelect(page, assistantMessages(page).first(), "Main", "answer");
			await askButton(page).click();
			await expect(asideMessageBox(page)).toHaveValue(
				asideDraftText("Main answer"),
			);
			await animationsFinished(sheet(page));
		};
		const answer = async (name: "Keep editing" | "Discard changes") => {
			await question(page).getByRole("button", { name }).click();
			await expect(question(page)).toHaveCount(0);
		};

		await test.step("a new aside as it was opened", async () => {
			await ask();
			await clickBackdrop(page);
			await expect(sheet(page)).toHaveCount(0);
			await expect(question(page)).toHaveCount(0);
		});

		await test.step("a changed new aside", async () => {
			await ask();
			await recordSheetClosing(page);
			const box = asideMessageBox(page);
			await box.fill("Half a question");
			await clickBackdrop(page);
			await expect(question(page)).toContainText("the new aside");
			await answer("Keep editing");
			await expect(box).toHaveValue("Half a question");

			// A click beside the question is an answer to it only.
			await clickBackdrop(page);
			await expect(question(page)).toBeVisible();
			await animationsFinished(question(page));
			await page.mouse.click(5, 5);
			await expect(question(page)).toHaveCount(0);
			await nextFrames(page);
			await expect(box).toHaveValue("Half a question");
			await expectSheetKept(page);

			await clickBackdrop(page);
			await answer("Discard changes");
			await expect(sheet(page)).toHaveCount(0);
		});

		await test.step("a changed edit", async () => {
			await openAside(page, conversation.id, asideReplyId);
			await recordSheetClosing(page);
			const message = asideUserMessages(page).first();
			await message.getByRole("button", { name: "Edit" }).click();
			const editor = message.getByRole("textbox");
			await editor.fill("Tell me less");
			await clickBackdrop(page);
			await expect(question(page)).toContainText(
				"the edited message in the aside",
			);
			await answer("Keep editing");
			await expect(editor).toHaveValue("Tell me less");
			await expectSheetKept(page);

			await clickBackdrop(page);
			await answer("Discard changes");
			await expect(sheet(page)).toHaveCount(0);
		});
	});

	test("keeps the sheet when what is over it is used or dismissed", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, asideReplyId } = await seedAside(api, llm);
		await openAside(page, conversation.id, asideReplyId);
		await recordSheetClosing(page);
		const reply = asideAssistantMessages(page).first();

		await test.step("a menu", async () => {
			await reply.getByRole("button", { name: "Regenerate" }).click();
			await expect(page.getByRole("menu")).toBeVisible();
			await animationsFinished(page.locator("body"));
			await clickBackdrop(page);
			await expect(page.getByRole("menu")).toHaveCount(0);
			await expectSheetKept(page);
		});

		await test.step("a dialog", async () => {
			const details = await openGenerationDetails(page, reply);
			await animationsFinished(details);
			await page.mouse.click(5, 5);
			await expect(details).toHaveCount(0);
			await nextFrames(page);
			await expectSheetKept(page);
		});

		await test.step("the Ask button", async () => {
			await dragSelect(page, reply, "words to", "about.");
			await expect(askButton(page)).toBeVisible();
			await animationsFinished(page.locator("body"));
			await clickBackdrop(page);
			await expect(askButton(page)).toHaveCount(0);
			await expectSheetKept(page);
		});

		await test.step("a selection dragged out of the sheet", async () => {
			const start = await textPoint(reply, "answer", "start");
			const { x } = await backdropPoint(page);
			await page.mouse.move(start.x, start.y);
			await page.mouse.down();
			await page.mouse.move(x, start.y, { steps: 8 });
			await page.mouse.up();
			await nextFrames(page);
			await expectSheetKept(page);
			await clearSelection(page);
			await expect(askButton(page)).toHaveCount(0);
		});

		await test.step("the notice of a failure", async () => {
			await page.route("**/api/conversations/*/messages", (route) =>
				route.fulfill({
					status: 500,
					json: { error: { code: "internal", message: "The disk is full." } },
				}),
			);
			await sendInAside(page, "Another question");
			const toast = page.locator("[data-sonner-toast]");
			await expect(toast).toBeVisible();
			await animationsFinished(toast);
			await toast.locator("[data-title]").click();
			await toast.getByRole("button", { name: "Close", exact: true }).click();
			await expect(toast).toHaveCount(0);
			await nextFrames(page);
			await expectSheetKept(page);
		});

		await clickBackdrop(page);
		await expect(sheet(page)).toHaveCount(0);
	});

	test("keeps the sheet when it is clicked while sliding in", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation } = await seedAside(api, llm);
		await page.goto(`/c/${conversation.id}`);
		// Stopped at the start, to the right of where it ends.
		const stopped = await page.addStyleTag({
			content:
				"[data-slot=sheet-content] { animation-play-state: paused !important; }",
		});
		await assistantMessages(page)
			.first()
			.getByRole("button", { name: "1 aside" })
			.click();
		await page.getByRole("menuitem", { name: /quoted part/ }).click();
		await expect(sheet(page)).toBeAttached();
		await recordSheetClosing(page);
		const left = await sheet(page).evaluate((element) =>
			element instanceof HTMLElement ? element.offsetLeft : 0,
		);
		const box = await boxOf(sheet(page));
		expect(box.x).toBeGreaterThan(left + 20);
		for (const x of [left + 10, box.x + 10]) {
			await page.mouse.click(x, box.height / 2);
			await nextFrames(page);
		}
		await expectSheetKept(page);

		await stopped.evaluate((element) =>
			element.parentNode?.removeChild(element),
		);
		await animationsFinished(sheet(page));
		await expectSheetKept(page);
		await clickBackdrop(page);
		await expect(sheet(page)).toHaveCount(0);
	});

	test("covers a phone's screen, with no backdrop to press", async ({
		page,
		api,
		llm,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		const { conversation, asideReplyId } = await seedAside(api, llm);
		await openAside(page, conversation.id, asideReplyId);
		await recordSheetClosing(page);
		expect(await boxOf(sheet(page))).toEqual({
			x: 0,
			y: 0,
			width: 390,
			height: 844,
		});
		await page.mouse.click(1, 422);
		await nextFrames(page);
		await expectSheetKept(page);
		await sheet(page).getByRole("button", { name: "Close aside" }).click();
		await expect(sheet(page)).toHaveCount(0);
	});

	test.describe("on a touch screen", () => {
		test.use({ hasTouch: true });

		test("closes the sheet with a tap on the backdrop, but not with a swipe", async ({
			page,
			api,
			llm,
		}) => {
			const { conversation, asideReplyId } = await seedAside(api, llm);
			await openAside(page, conversation.id, asideReplyId);
			await recordSheetClosing(page);
			const { x, y } = await backdropPoint(page);
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x, y }],
			});
			for (const dy of [20, 60, 100]) {
				await cdp.send("Input.dispatchTouchEvent", {
					type: "touchMove",
					touchPoints: [{ x, y: y - dy }],
				});
			}
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchEnd",
				touchPoints: [],
			});
			await nextFrames(page);
			await expectSheetKept(page);

			await page.touchscreen.tap(x, y);
			await expect(sheet(page)).toHaveCount(0);
		});
	});

	test("paints the sheet like what covers the text in it in the dark scheme", async ({
		page,
		api,
		llm,
	}) => {
		await page.emulateMedia({ colorScheme: "dark" });
		const { conversation, asideReplyId } = await seedAside(api, llm);
		await openAside(page, conversation.id, asideReplyId);
		const colorsOf = (locator: Locator) =>
			locator.evaluate((element) => {
				const style = getComputedStyle(element);
				return { background: style.backgroundColor, text: style.color };
			});
		const colors = await colorsOf(sheet(page));
		expect(colors).toEqual(await colorsOf(page.locator("body")));
		for (const covering of [
			sheet(page).locator("header"),
			asideAssistantMessages(page).locator(".sticky-above-composer"),
			sheet(page).locator(".sticky.bottom-0"),
		]) {
			expect(await colorsOf(covering)).toEqual(colors);
		}
	});

	test("opens the generation details, Regenerate with changes and the aside list from the sheet", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, asideReplyId } = await seedAside(api, llm);
		llm.reply("Nested answer");
		await sendAside(api, conversation.id, asideReplyId, "words to ask", "Why?");
		await waitForConversation(api, conversation.id);
		await openAside(page, conversation.id, asideReplyId);
		const reply = asideAssistantMessages(page).first();
		await expect(reply.getByText("Aside answer with")).toBeVisible();

		await test.step("generation details", async () => {
			const details = await openGenerationDetails(page, reply);
			await details.getByRole("tab", { name: "Steps" }).click();
			await expect(details.getByRole("list", { name: "Output" })).toContainText(
				"Aside answer with words to ask about.",
			);
			await details.getByRole("button", { name: "Close", exact: true }).click();
			await expect(details).toHaveCount(0);
			await expect(sheet(page)).toBeVisible();
		});

		await test.step("aside list", async () => {
			await reply.getByRole("button", { name: "1 aside" }).click();
			await page.getByRole("menuitem", { name: /words to ask/ }).click();
			await expect(
				asideAssistantMessages(page).getByText("Nested answer"),
			).toBeVisible();
			await sheet(page)
				.getByRole("button", { name: "Back to the outer aside" })
				.click();
			await expect(reply.getByText("Aside answer with")).toBeVisible();
		});

		await test.step("Regenerate with changes", async () => {
			await chooseRegenerate(page, reply, "Regenerate with changes…");
			const dialog = page.getByRole("dialog", {
				name: "Regenerate with changes",
			});
			await dialog.getByLabel("System prompt").fill("Answer briefly.");
			llm.reply("Regenerated aside answer");
			await dialog.getByRole("button", { name: "Regenerate" }).click();
			await expect(dialog).toHaveCount(0);
			await expect(reply.getByText("Regenerated aside answer")).toBeVisible();
			await expect(reply.getByText("2/2")).toBeVisible();
			await expect(sheet(page)).toBeVisible();
			const body = llm.requestsOf("reply").at(-1)?.body;
			expect(JSON.stringify(body)).toContain("Answer briefly.");
		});
	});

	// The Ask button is rendered outside the sheet.
	test("opens a new aside from a reply in the sheet without closing it", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, asideReplyId } = await seedAside(api, llm);
		await openAside(page, conversation.id, asideReplyId);
		await recordSheetClosing(page);

		await dragSelect(
			page,
			asideAssistantMessages(page).first(),
			"words to",
			"about.",
		);
		await askButton(page).click();
		await expect(asideMessageBox(page)).toHaveValue(
			asideDraftText("words to ask about."),
		);
		await expect(asideMessageBox(page)).toBeFocused();
		await expect(asideUserMessages(page)).toHaveCount(0);
		await expectSheetKept(page);
	});

	test("keeps the sheet when the browser's history replaces a new aside in it", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, asideReplyId } = await seedAside(api, llm);
		llm.reply("Nested answer to ask about.");
		await sendAside(api, conversation.id, asideReplyId, "words", "Which?");
		await waitForConversation(api, conversation.id);
		await openAside(page, conversation.id, asideReplyId);
		await asidePane(page).getByRole("button", { name: "1 aside" }).click();
		await page.getByRole("menuitem").click();
		await expect(asideUserMessages(page)).toContainText("Which?");
		await recordSheetClosing(page);

		await dragSelect(
			page,
			asideAssistantMessages(page).first(),
			"answer",
			"about.",
		);
		await askButton(page).click();
		await expect(asideMessageBox(page)).toHaveValue(
			asideDraftText("answer to ask about."),
		);
		await expect(page).not.toHaveURL(/[?&]aside=/);
		await page.goBack();
		await expect(asideUserMessages(page)).toContainText("Tell me more");
		await expect(asideMessageBox(page)).toHaveValue("");
		await expectSheetKept(page);
	});
});
