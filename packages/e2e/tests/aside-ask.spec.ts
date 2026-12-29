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
import {
	clearSelection,
	dragSelect,
	nextFrames,
	selectedText,
	selectionBox,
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
	askDialog,
	askMessageBox,
	assistantMessages,
	expectFocusedAtEnd,
	mainThread,
	messageBox,
} from "../src/ui.ts";

const INTRO =
	"Intro paragraph with **bold words** and inline math \\(x^2 + y^2\\) here.";

const REPLY = [
	INTRO,
	"",
	"Display math follows:",
	"",
	"\\[",
	"E = mc^2",
	"\\]",
	"",
	"Dollar math follows with $$z_1$$ inline:",
	"",
	"$$",
	"a + b",
	"$$",
	"",
	"Code follows:",
	"",
	"```ts",
	"const answer = 42;",
	"console.log(answer);",
	"```",
	"",
	"Table follows:",
	"",
	"| Name | Value |",
	"| --- | --- |",
	"| Alpha | One |",
	"| Beta | Two |",
	"",
	"List follows:",
	"",
	"- first item",
	"- second *emphasis* item",
	"- third item",
	"",
	"Plain paragraph with `inline code` and **strong** text.",
	"",
	"Closing paragraph with several plain words.",
].join("\n");

// The source of `REPLY` from the start of `from` to the end of `to`.
function sourceBetween(from: string, to: string): string {
	const start = REPLY.indexOf(from);
	const end = REPLY.indexOf(to, start) + to.length;
	if (start === -1 || end < start + to.length) {
		throw new Error(`Not in the reply: ${from} / ${to}`);
	}
	return REPLY.slice(start, end);
}

// A conversation whose "Question" got `reply`, opened at it; returns the
// conversation and the reply's id.
async function openReply(
	page: Page,
	api: ApiClient,
	llm: FakeLlm,
	reply = REPLY,
	asides: { quote: string; answer: string }[] = [],
) {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply(reply);
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const replyId = postedMessage(posted, "assistant").id;
	await waitForConversation(api, conversation.id);
	for (const { quote, answer } of asides) {
		llm.reply(answer);
		await sendAside(api, conversation.id, replyId, quote, "Tell me more");
		await waitForConversation(api, conversation.id);
	}
	await page.goto(`/c/${conversation.id}`);
	const message = assistantMessages(page).first();
	await expect(message).toHaveAttribute("aria-busy", "false");
	await expect(message.locator(".katex").first()).toBeVisible();
	return { conversation, replyId, message };
}

// Leaves the dialog closed again.
async function askAndExpectQuote(page: Page, quote: string): Promise<void> {
	await askButton(page).click();
	await expect(askMessageBox(page)).toHaveValue(asideDraftText(quote));
	await page.keyboard.press("Escape");
	await expect(askDialog(page)).toHaveCount(0);
}

function askPopover(page: Page): Locator {
	return page.getByRole("dialog", { name: "Ask about the selection" });
}

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("Not visible");
	return box;
}

// Checks that the Ask button is right above the line at `y`.
async function expectAskAbove(page: Page, y: number): Promise<void> {
	await expect(askButton(page)).toBeVisible();
	await animationsFinished(askPopover(page));
	const button = await boxOf(askButton(page));
	const bottom = button.y + button.height;
	expect(bottom).toBeLessThanOrEqual(y);
	expect(bottom).toBeGreaterThan(y - 40);
}

async function clipboardText(page: Page): Promise<string> {
	return page.evaluate(() => navigator.clipboard.readText());
}

test("shows Ask next to a dragged selection once the mouse is released", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);

	await dragSelect(page, message, "Closing", "several", async () => {
		await expect
			.poll(() => selectedText(page))
			.toBe("Closing paragraph with several");
		await nextFrames(page);
		await expect(askButton(page)).toHaveCount(0);
	});
	await expect(askButton(page)).toBeVisible();
	await animationsFinished(askPopover(page));

	const selection = await selectionBox(page);
	if (selection === null) throw new Error("No selection");
	const button = await boxOf(askButton(page));
	// Above the start of the selection, though it was extended downwards.
	expect(button.y + button.height).toBeLessThanOrEqual(selection.y + 2);
	expect(button.y).toBeGreaterThan(selection.y - 80);
	expect(button.x + button.width).toBeGreaterThan(selection.x);
	expect(button.x).toBeLessThan(selection.x + selection.width + 40);

	await askAndExpectQuote(page, "Closing paragraph with several");
});

test("shows Ask above the first line of a backward selection", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);

	const start = await textPoint(message, "Plain paragraph", "start", {
		center: true,
	});
	const end = await textPoint(message, "several", "end", {
		after: "Plain paragraph",
	});
	await page.mouse.move(end.x, end.y);
	await page.mouse.down();
	await page.mouse.move(start.x, start.y, { steps: 8 });
	await page.mouse.up();
	await expect(askButton(page)).toBeVisible();
	await animationsFinished(askPopover(page));

	const selection = await selectionBox(page);
	if (selection === null) throw new Error("No selection");
	const button = await boxOf(askButton(page));
	expect(button.y + button.height).toBeLessThanOrEqual(selection.y + 2);
	expect(button.y).toBeGreaterThan(selection.y - 80);
});

test("shows Ask after a double or triple click", async ({ page, api, llm }) => {
	const { message } = await openReply(page, api, llm);

	const word = await textPoint(message, "several", "start", { center: true });
	await page.mouse.dblclick(word.x, word.y);
	await expect.poll(() => selectedText(page)).toMatch(/^several\s?$/);
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(page, "several");

	const plain = await textPoint(message, "Plain", "start", { center: true });
	await page.mouse.click(plain.x, plain.y, { clickCount: 3 });
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(
		page,
		"Plain paragraph with `inline code` and **strong** text.",
	);
});

// Chromium's own paragraph selection stops at the block boxes inside KaTeX's
// output.
test("quotes the whole paragraph with inline math on a triple click", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);
	const intro = await textPoint(message, "Intro", "start", { center: true });
	await page.mouse.click(intro.x, intro.y, { clickCount: 3 });
	await expect
		.poll(() => selectedText(page))
		.toMatch(/^Intro paragraph with .* here\.$/s);
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(page, INTRO);
});

test("quotes the whole paragraph on a triple click after inline math", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);
	// Chromium starts this paragraph at the end of the math.
	const after = await textPoint(message, "here.", "start", { center: true });
	await page.mouse.click(after.x, after.y, { clickCount: 3 });
	await expect
		.poll(() => selectedText(page))
		.toMatch(/^Intro paragraph with .* here\.$/s);
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(page, INTRO);
});

test("quotes the whole paragraph with inline math on a triple click beside its line", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);
	const end = await textPoint(message, "here.", "end", { center: true });
	const paragraph = await boxOf(message.locator("p").first());
	// Blank space on the paragraph's line, where the paragraph is the target.
	const x = Math.min(end.x + 40, paragraph.x + paragraph.width - 4);
	expect(x).toBeGreaterThan(end.x + 8);
	await page.mouse.click(x, end.y, { clickCount: 3 });
	await expect
		.poll(() => selectedText(page))
		.toMatch(/^Intro paragraph with .* here\.$/s);
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(page, INTRO);
});

test("quotes the whole paragraph with inline math on a triple click on an aside mark", async ({
	page,
	api,
	llm,
}) => {
	const marked = "Marked para with \\(m\\) math and markedword end.";
	const { message } = await openReply(
		page,
		api,
		llm,
		`${marked}\n\n$$\nE = mc^2\n$$`,
		[{ quote: "markedword", answer: "About the word." }],
	);
	const mark = message.locator("mark", { hasText: "markedword" });
	await expect(mark).toBeVisible();
	// The first click opens the aside, which moves the line, so the other
	// clicks land beside it.
	const word = await textPoint(mark, "markedword", "start", { center: true });
	await page.mouse.click(word.x, word.y, { clickCount: 3 });
	await expect
		.poll(() => selectedText(page))
		.toMatch(/^Marked para with .* end\.$/s);
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(page, marked);
});

// Chromium ends the selection of a reply's last paragraph (or code line) after
// its text, at the start of the reply's last row.
const LAST_BLOCKS: {
	name: string;
	reply: string;
	click: string;
	selected: RegExp;
	quote: string;
}[] = [
	{
		name: "paragraph",
		reply: REPLY,
		click: "Closing",
		selected: /^Closing paragraph with several plain words\.\s*$/,
		quote: "Closing paragraph with several plain words.",
	},
	{
		name: "paragraph with inline math",
		reply:
			"Opening para with \\(a\\) math.\n\nClosing para with \\(x^2\\) math end.",
		click: "Closing",
		selected: /^Closing para with .* math end\.\s*$/s,
		quote: "Closing para with \\(x^2\\) math end.",
	},
	{
		name: "list item",
		reply: "Opening para with \\(a\\) math.\n\n- first item\n- last item here",
		click: "last item",
		selected: /^last item here\s*$/,
		quote: "last item here",
	},
	{
		name: "code line",
		reply:
			"Opening para with \\(a\\) math.\n\n```ts\nconst first = 1;\nconst last = 2;\n```",
		click: "last",
		selected: /^const last = 2;\s*$/,
		quote: "const last = 2;",
	},
];

for (const { name, reply, click, selected, quote } of LAST_BLOCKS) {
	test(`quotes the reply's last ${name} on a triple click`, async ({
		page,
		api,
		llm,
	}) => {
		const { message } = await openReply(page, api, llm, reply);
		const point = await textPoint(message, click, "start", { center: true });
		await page.mouse.click(point.x, point.y, { clickCount: 3 });
		await expect.poll(() => selectedText(page)).toMatch(selected);
		await expectAskAbove(page, point.y);
		await askAndExpectQuote(page, quote);
	});
}

test("shows no Ask for a selection running into the reply's last row", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);
	await dragSelect(page, message, "Closing", "fake-model");
	await expect
		.poll(() => selectedText(page))
		.toMatch(/^Closing paragraph .*fake-model$/s);
	await nextFrames(page);
	await expect(askButton(page)).toHaveCount(0);
});

for (const direction of ["down", "up"] as const) {
	test(`quotes all the paragraphs of a triple-click drag ${direction} from inline math`, async ({
		page,
		api,
		llm,
	}) => {
		const paragraphs = [
			"First para with \\(m\\) math end.",
			"Second plain para end.",
			"Third para words end.",
		];
		const { message } = await openReply(
			page,
			api,
			llm,
			// The selection of a reply's last paragraph runs out of its text.
			[...paragraphs, "Last plain para end."].join("\n\n"),
		);
		const first = await textPoint(message, "First", "start", { center: true });
		const third = await textPoint(message, "Third", "start");
		const [from, to] = direction === "down" ? [first, third] : [third, first];
		await page.mouse.click(from.x, from.y, { clickCount: 2 });
		await page.mouse.down({ clickCount: 3 });
		await page.mouse.move(to.x, to.y, { steps: 8 });
		await page.mouse.up({ clickCount: 3 });
		await expect
			.poll(() => selectedText(page))
			.toMatch(
				/^First para with .* math end\.\s+Second plain para end\.\s+Third para words end\.\s*$/s,
			);
		await expect(askButton(page)).toBeVisible();
		await askAndExpectQuote(page, paragraphs.join("\n\n"));
	});
}

test("shows Ask for a selection made with the keyboard", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);

	// Chromium does not extend a collapsed caret in text that is not
	// editable, so the selection starts with a word and the keyboard extends it.
	const word = await textPoint(message, "bold words", "start", {
		center: true,
	});
	await page.mouse.dblclick(word.x, word.y);
	await expect.poll(() => selectedText(page)).toBe("bold");
	await expect(askButton(page)).toBeVisible();
	for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
	await expect.poll(() => selectedText(page)).toBe("bold words");
	await expect(askButton(page)).toBeVisible();
	await askAndExpectQuote(page, "bold words");

	const again = await textPoint(message, "bold words", "start", {
		center: true,
	});
	await page.mouse.dblclick(again.x, again.y);
	await expect.poll(() => selectedText(page)).toBe("bold");
	for (let i = 0; i < 10; i++) await page.keyboard.press("Shift+ArrowRight");
	for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowLeft");
	await expect.poll(() => selectedText(page)).toBe("bold words a");
	await askAndExpectQuote(page, "bold words** a");
});

// Chromium extends a caret with the keyboard in text that is not editable
// only while caret browsing, which cannot be turned on here, so the selection
// API does what the keys would.
test("shows Ask for a selection extended from a caret without the mouse", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);
	const caret = await textPoint(message, "several", "start", { center: true });
	await page.mouse.click(caret.x, caret.y);
	await nextFrames(page);
	expect(await selectedText(page)).toBe("");
	await expect(askButton(page)).toHaveCount(0);

	const extendByWord = () =>
		page.evaluate(() =>
			document.getSelection()?.modify("extend", "forward", "word"),
		);
	await extendByWord();
	await expect.poll(() => selectedText(page)).toMatch(/^several\s?$/);
	await expectAskAbove(page, caret.y);
	await extendByWord();
	await expect.poll(() => selectedText(page)).toMatch(/^several plain\s?$/);
	await askAndExpectQuote(page, "several plain");
});

test("quotes a part of a <strong> tag in a table cell", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(
		page,
		api,
		llm,
		[
			"| Plan | Notes |",
			"| --- | --- |",
			"| First | Costs <strong>much less money</strong> now<br>and later |",
			"",
			"With \\(a\\) math.",
		].join("\n"),
	);
	const cell = message.getByRole("cell", { name: /^Costs/ });
	await expect(cell.locator("strong")).toHaveText("much less money");

	await dragSelect(page, cell, "less", "money");
	await expect.poll(() => selectedText(page)).toBe("less money");
	await askAndExpectQuote(page, "less money");

	// Reaching out of the tag takes its end along.
	await dragSelect(page, cell, "less", "now");
	await expect.poll(() => selectedText(page)).toBe("less money now");
	await askAndExpectQuote(page, "less money</strong> now");
});

test.describe("on a small screen", () => {
	const VIEWPORT = { width: 420, height: 640 };
	test.use({ viewport: VIEWPORT });

	test("keeps Ask within the view at its left and right edges", async ({
		page,
		api,
		llm,
	}) => {
		const line = "\u3042".repeat(100);
		const { message } = await openReply(
			page,
			api,
			llm,
			`${line}\n\n${line}\n\n${line}\n\n$$y$$`,
		);
		const paragraph = message.locator("p").nth(1);
		await paragraph.evaluate((e) => e.scrollIntoView({ block: "center" }));

		// Selects in the paragraph's first line, `from` to `to` pixels from its
		// left edge.
		const selectInLine = async (from: number, to: number) => {
			await clearSelection(page);
			const box = await boxOf(paragraph);
			await page.mouse.move(box.x + from, box.y + 10);
			await page.mouse.down();
			await page.mouse.move(box.x + to, box.y + 10, { steps: 4 });
			await page.mouse.up();
			await expect(askButton(page)).toBeVisible();
			await animationsFinished(askPopover(page));
			const selection = await selectionBox(page);
			if (selection === null) throw new Error("No selection");
			const popover = await boxOf(askPopover(page));
			expect(popover.x).toBeGreaterThanOrEqual(0);
			expect(popover.x + popover.width).toBeLessThanOrEqual(VIEWPORT.width);
			expect(popover.y + popover.height).toBeLessThanOrEqual(selection.y);
			expect(popover.y + popover.height).toBeGreaterThan(selection.y - 40);
			return { center: selection.x + selection.width / 2, popover };
		};
		const width = (await boxOf(paragraph)).width;

		// Centered on these selections, it would leave the view (or its padding).
		const left = await selectInLine(1, 12);
		expect(left.center - left.popover.width / 2).toBeLessThan(left.popover.x);
		const right = await selectInLine(width - 20, width - 1);
		expect(right.center - right.popover.width / 2).toBeGreaterThan(
			right.popover.x,
		);
	});
});

test("takes Ask along when its selection is scrolled away", async ({
	page,
	api,
	llm,
}) => {
	const paragraphs = Array.from(
		{ length: 60 },
		(_, i) => `Paragraph number ${i + 1} of a long reply.`,
	);
	const { message } = await openReply(
		page,
		api,
		llm,
		`${paragraphs.join("\n\n")}\n\n$$y$$`,
	);
	const main = mainThread(page);
	const viewport = page.viewportSize();
	if (viewport === null) throw new Error("No viewport");
	await dragSelect(page, message, "number 30", "long reply.");
	await expect(askButton(page)).toBeVisible();
	await animationsFinished(askPopover(page));
	const startTop = await main.evaluate((e) => e.scrollTop);
	const startY = (await selectionBox(page))?.y ?? 0;

	// Scrolls the selection to `y` and returns how far below its top the
	// button is (negative above it).
	const scrollSelectionTo = async (y: number) => {
		await main.evaluate(
			(e, top) => {
				e.scrollTop = top;
			},
			startTop + startY - y,
		);
		await expect
			.poll(async () => Math.abs(((await selectionBox(page))?.y ?? 0) - y))
			.toBeLessThanOrEqual(1);
		await nextFrames(page);
		return Math.round((await boxOf(askButton(page))).y - y);
	};
	const above = await scrollSelectionTo(startY);
	expect(above).toBeLessThan(0);

	// Under the header without room above it: below the line, still in view.
	const header = await boxOf(main.locator("header").first());
	const below = await scrollSelectionTo(header.height - 25);
	expect(below).toBeGreaterThan(0);
	expect(below).toBeLessThan(40);
	await expect(askButton(page)).toBeInViewport({ ratio: 1 });

	// Out of the view with its selection, rather than left at the edge.
	await scrollSelectionTo(-200);
	await expect(askButton(page)).not.toBeInViewport();
	await scrollSelectionTo(viewport.height + 200);
	await expect(askButton(page)).not.toBeInViewport();

	expect(await scrollSelectionTo(startY)).toBe(above);
	await askAndExpectQuote(page, "number 30 of a long reply.");
});

test("keeps Ask next to the selection while scrolling", async ({
	page,
	api,
	llm,
}) => {
	const paragraphs = Array.from(
		{ length: 30 },
		(_, i) => `Paragraph number ${i + 1} of a long reply.`,
	);
	const { message } = await openReply(
		page,
		api,
		llm,
		`${paragraphs.join("\n\n")}\n\n$$y$$`,
	);
	await dragSelect(page, message, "number 15", "long reply.");
	await expect(askButton(page)).toBeVisible();
	await animationsFinished(askPopover(page));

	const offset = async () => {
		const selection = await selectionBox(page);
		const button = await askButton(page).boundingBox();
		if (selection === null || button === null) return null;
		return {
			top: selection.y,
			dx: Math.round(button.x - selection.x),
			dy: Math.round(button.y - selection.y),
		};
	};
	const before = await offset();
	if (before === null) throw new Error("No selection");

	const thread = await boxOf(mainThread(page));
	await page.mouse.move(
		thread.x + thread.width / 2,
		thread.y + thread.height / 2,
	);
	await page.mouse.wheel(0, 120);
	await expect
		.poll(async () => (await offset())?.top)
		.toBeLessThan(before.top - 50);
	await expect.poll(offset).toMatchObject({ dx: before.dx, dy: before.dy });
	await expect(askButton(page)).toBeVisible();
});

test("quotes the Markdown source of the selection", async ({
	page,
	api,
	llm,
}) => {
	const { message } = await openReply(page, api, llm);
	const cases: { name: string; from: string; to: string }[] = [
		{ name: "inline math", from: "inline math", to: "here." },
		{ name: "display math", from: "Display math", to: "Dollar math" },
		{ name: "dollar math", from: "Dollar math follows", to: "Code follows:" },
		{ name: "a code block", from: "Code follows", to: "Table follows" },
		{ name: "a table", from: "Alpha", to: "Two" },
		{ name: "a list", from: "first", to: "third item" },
	];
	for (const { name, from, to } of cases) {
		await test.step(name, async () => {
			await dragSelect(page, message, from, to);
			await expect(askButton(page)).toBeVisible();
			await askAndExpectQuote(page, sourceBetween(from, to));
		});
	}

	await test.step("inside a code block", async () => {
		const code = message.locator("pre code");
		await expect(code.locator("span[style]").first()).toBeVisible();
		await dragSelect(page, code, "const answer", "log(answer);");
		await expect(askButton(page)).toBeVisible();
		await askAndExpectQuote(page, "const answer = 42;\nconsole.log(answer);");
	});
});

test.describe("on a touch screen", () => {
	test.use({
		hasTouch: true,
		// For the code block's copy button.
		permissions: ["clipboard-read", "clipboard-write"],
	});

	// Selects `word` in the reply with Ask shown, as a long press leaves it
	// (the headless shell selects nothing on one).
	async function selectWord(page: Page, message: Locator, word: string) {
		await textPoint(message, word, "start", { center: true });
		await message.getByText(word).evaluate((element, word) => {
			const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				const start = node.textContent?.indexOf(word) ?? -1;
				if (start === -1) continue;
				document
					.getSelection()
					?.setBaseAndExtent(node, start, node, start + word.length);
				return;
			}
			throw new Error(`Text not found: ${word}`);
		}, word);
		await expect(askButton(page)).toBeVisible();
		await animationsFinished(askPopover(page));
		expect(await selectedText(page)).toBe(word);
	}

	test("clears the selection with a tap elsewhere, but not with a scroll or a tap on it", async ({
		page,
		api,
		llm,
	}) => {
		const { message } = await openReply(page, api, llm);
		// Keeps Chromium from clearing the selection by itself, as Safari on iOS
		// does not.
		await page.evaluate(() =>
			document.addEventListener("mousedown", (event) => event.preventDefault()),
		);

		await test.step("a tap on other text", async () => {
			await selectWord(page, message, "several");
			const other = await textPoint(message, "Plain", "start");
			await page.touchscreen.tap(other.x, other.y);
			await expect(askButton(page)).toHaveCount(0);
			expect(await selectedText(page)).toBe("");
		});

		await test.step("a tap on a button, which still works", async () => {
			await selectWord(page, message, "Dollar");
			await message.getByRole("button", { name: "Copy code" }).tap();
			await expect(
				message.getByRole("button", { name: "Copied" }),
			).toBeVisible();
			await expect(askButton(page)).toHaveCount(0);
			expect(await selectedText(page)).toBe("");
		});

		await test.step("a tap on the selection", async () => {
			await selectWord(page, message, "several");
			const word = await textPoint(message, "several", "end");
			await page.touchscreen.tap(word.x, word.y);
			await nextFrames(page);
			expect(await selectedText(page)).toBe("several");
			await expect(askButton(page)).toBeVisible();
		});

		await test.step("a scroll", async () => {
			const main = mainThread(page);
			const scrollTop = () => main.evaluate((e) => e.scrollTop);
			const top = await scrollTop();
			const { x, y } = await textPoint(message, "Plain", "start");
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x, y }],
			});
			for (const dy of [20, 60, 100]) {
				await cdp.send("Input.dispatchTouchEvent", {
					type: "touchMove",
					touchPoints: [{ x, y: y + dy }],
				});
			}
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchEnd",
				touchPoints: [],
			});
			await expect.poll(scrollTop).toBeLessThan(top - 40);
			expect(await selectedText(page)).toBe("several");
			await expect(askButton(page)).toBeVisible();
		});

		await test.step("a tap on Ask", async () => {
			await askButton(page).tap();
			await expect(askMessageBox(page)).toHaveValue(asideDraftText("several"));
			await expectFocusedAtEnd(askMessageBox(page));
		});
	});
});

test.describe("the dialog", () => {
	const QUOTE = "Closing paragraph with several plain words.";
	const WIDE = { width: 1280, height: 900 };
	const NARROW = { width: 800, height: 900 };

	async function openDialog(page: Page, message: Locator) {
		await dragSelect(page, message, "Closing", "words.");
		await askButton(page).click();
		await expect(askMessageBox(page)).toHaveValue(asideDraftText(QUOTE));
		await animationsFinished(askDialog(page));
	}

	function question(page: Page): Locator {
		return page.getByRole("dialog", { name: "Discard unsaved changes?" });
	}

	const sendButton = (page: Page) =>
		askDialog(page).getByRole("button", { name: "Send" });
	const closeButton = (page: Page) =>
		askDialog(page).getByRole("button", { name: "Close", exact: true });
	const toast = (page: Page) => page.locator("[data-sonner-toast]");

	// Holds the answers to what is sent until the returned function is called.
	async function holdAnswers(page: Page): Promise<() => void> {
		const release = Promise.withResolvers<void>();
		await page.route("**/api/conversations/*/messages", async (route) => {
			const response = await route.fetch();
			await release.promise;
			await route.fulfill({ response });
		});
		return release.resolve;
	}

	for (const [screen, viewport] of [
		["wide", WIDE],
		["narrow", NARROW],
	] as const) {
		test(`sends the question, which the pane shows with its reply on a ${screen} screen`, async ({
			page,
			api,
			llm,
		}) => {
			await page.setViewportSize(viewport);
			const { conversation, message, replyId } = await openReply(
				page,
				api,
				llm,
			);
			await openDialog(page, message);
			await expectFocusedAtEnd(askMessageBox(page));
			await expect(asidePane(page)).toHaveCount(0);
			await expect(page).toHaveURL(`/c/${conversation.id}`);

			const stream = llm.replyStream();
			await page.keyboard.type(", in short");
			await sendButton(page).click();
			await stream.request;
			await stream.send("Part one,");
			await expect(askDialog(page)).toHaveCount(0);
			await expect(
				page.getByRole(screen === "wide" ? "complementary" : "dialog", {
					name: "Aside",
					exact: true,
				}),
			).toBeVisible();
			await expect(asideUserMessages(page)).toContainText(
				"ここについて詳しく説明して, in short",
			);
			const reply = asideAssistantMessages(page);
			await expect(reply).toContainText("Part one,");
			await expect(reply).toHaveAttribute("aria-busy", "true");
			await stream.send(" part two.");
			await expect(reply).toContainText("Part one, part two.");
			await stream.finish();
			await expect(reply).toHaveAttribute("aria-busy", "false");

			const { messages, activeLeafId } = await waitForConversation(
				api,
				conversation.id,
			);
			expect(activeLeafId).toBe(replyId);
			const [root, leaf] = messages.slice(-2);
			expect(root).toMatchObject({
				parentId: replyId,
				aside: { quote: QUOTE },
			});
			await expect(page).toHaveURL(`/c/${conversation.id}?aside=${leaf?.id}`);

			// The next question goes on in the aside.
			await expect(asideMessageBox(page)).toHaveValue("");
			await expect(asideMessageBox(page)).toBeFocused();
		});
	}

	test("sends the attached files and the changed settings", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, message } = await openReply(page, api, llm);
		await openDialog(page, message);
		await askMessageBox(page).fill("What is this?");
		await askDialog(page)
			.getByLabel("Files to attach")
			.setInputFiles({
				name: "notes.txt",
				mimeType: "text/plain",
				buffer: Buffer.from("My notes"),
			});
		await expect(
			askDialog(page).getByRole("list", { name: "Attachments to send" }),
		).toContainText("notes.txt");

		await askDialog(page)
			.getByRole("button", { name: "Generation settings" })
			.click();
		const settings = page.getByRole("dialog", { name: "Generation settings" });
		await settings.getByLabel("System prompt").fill("Answer briefly.");
		await settings.getByRole("button", { name: "Apply" }).click();
		await expect(settings).toHaveCount(0);
		await expect(askMessageBox(page)).toHaveValue("What is this?");
		await askDialog(page)
			.getByRole("button", { name: "View diff from the preset" })
			.click();
		const diff = page.getByRole("dialog", { name: /^Changes from preset/ });
		await expect(diff).toContainText("Answer briefly.");
		await animationsFinished(diff);
		// Beside both: only the one on top closes.
		await page.mouse.click(5, 5);
		await expect(diff).toHaveCount(0);
		await nextFrames(page);
		await expect(askMessageBox(page)).toHaveValue("What is this?");

		llm.reply("Aside answer");
		await askMessageBox(page).focus();
		await page.keyboard.press("ControlOrMeta+Enter");
		await expect(asideAssistantMessages(page)).toContainText("Aside answer");
		await expect(asideUserMessages(page)).toContainText("notes.txt");
		const request = llm.requestsOf("reply").at(-1);
		expect(request?.lastUserText).toContain("What is this?");
		const body = JSON.stringify(request?.body);
		expect(body).toContain("Answer briefly.");
		expect(body).toContain("My notes");
		const { messages } = await waitForConversation(api, conversation.id);
		expect(messages.at(-2)?.content).toMatchObject([
			{ type: "file", filename: "notes.txt" },
			{ type: "text", text: "What is this?" },
		]);
	});

	test("stays with what was written when sending fails", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, message } = await openReply(page, api, llm);
		await openDialog(page, message);
		await askMessageBox(page).fill("What is this?");
		const url = "**/api/conversations/*/messages";
		await page.route(url, (route) =>
			route.fulfill({
				status: 500,
				json: { error: { code: "internal", message: "The disk is full." } },
			}),
		);
		await sendButton(page).click();
		await expect(askDialog(page).getByRole("alert")).toHaveText(
			"The disk is full.",
		);
		await expect(askMessageBox(page)).toHaveValue("What is this?");
		await expect(toast(page)).toHaveCount(0);
		await expect(asidePane(page)).toHaveCount(0);
		await expect(page).toHaveURL(`/c/${conversation.id}`);

		await page.unroute(url);
		llm.reply("Aside answer");
		await sendButton(page).click();
		await expect(asideAssistantMessages(page)).toContainText("Aside answer");
		await expect(asideUserMessages(page)).toContainText("What is this?");
	});

	test("tells of the aside in a toast when closed before the answer", async ({
		page,
		api,
		llm,
	}) => {
		const { conversation, message } = await openReply(page, api, llm);
		await openDialog(page, message);
		await askMessageBox(page).fill("What is this?");
		const release = await holdAnswers(page);
		llm.reply("Aside answer");
		await sendButton(page).click();
		await expect(sendButton(page)).toBeDisabled();
		await closeButton(page).click();
		await expect(askDialog(page)).toHaveCount(0);
		await expect(question(page)).toHaveCount(0);

		release();
		await expect(toast(page)).toContainText("Aside created");
		await nextFrames(page);
		await expect(asidePane(page)).toHaveCount(0);
		await expect(page).toHaveURL(`/c/${conversation.id}`);
		await toast(page).getByRole("link", { name: "Open" }).click();
		await expect(asideUserMessages(page)).toContainText("What is this?");
		await expect(asideAssistantMessages(page)).toContainText("Aside answer");
		await expect(page).toHaveURL(/[?&]aside=/);
	});

	test("closes with its button and Escape, asking first once changed, but not with a press beside it", async ({
		page,
		api,
		llm,
	}) => {
		const { message } = await openReply(page, api, llm);
		const closings = [
			() => closeButton(page).click(),
			() => page.keyboard.press("Escape"),
		];

		await test.step("unchanged", async () => {
			for (const close of closings) {
				await openDialog(page, message);
				await page.mouse.click(5, 5);
				await nextFrames(page);
				await expect(askDialog(page)).toBeVisible();
				await close();
				await expect(askDialog(page)).toHaveCount(0);
				await expect(question(page)).toHaveCount(0);
			}
		});

		await test.step("changed", async () => {
			for (const close of closings) {
				await openDialog(page, message);
				await page.keyboard.type("!");
				const changed = `${asideDraftText(QUOTE)}!`;
				await page.mouse.click(5, 5);
				await nextFrames(page);
				await expect(question(page)).toHaveCount(0);
				await close();
				await expect(question(page)).toContainText(
					"Your changes to the new aside have not been saved.",
				);
				await question(page)
					.getByRole("button", { name: "Keep editing" })
					.click();
				await expect(askMessageBox(page)).toHaveValue(changed);
				await expect(askMessageBox(page)).toBeFocused();
				await close();
				await question(page)
					.getByRole("button", { name: "Discard changes" })
					.click();
				await expect(askDialog(page)).toHaveCount(0);
			}
		});
		await expect(asidePane(page)).toHaveCount(0);
	});

	test("keeps a long quote and many files within a small screen", async ({
		page,
		api,
		llm,
	}) => {
		const line = "Words of a long paragraph to ask about, one after another.";
		const { message } = await openReply(
			page,
			api,
			llm,
			`${Array.from({ length: 40 }, () => line).join("\n\n")}\n\n$$y$$`,
		);
		await page.setViewportSize({ width: 390, height: 600 });
		await message.evaluate((element) => {
			const paragraphs = element.querySelectorAll("p");
			const last = paragraphs[30];
			if (paragraphs[0] === undefined || last === undefined) return;
			document
				.getSelection()
				?.setBaseAndExtent(paragraphs[0], 0, last, last.childNodes.length);
		});
		// To the start of the selection, where the button is.
		await mainThread(page).evaluate((e) => e.scrollTo(0, 0));
		await askButton(page).click();
		await askDialog(page)
			.getByLabel("Files to attach")
			.setInputFiles(
				Array.from({ length: 12 }, (_, i) => ({
					name: `notes-of-the-day-${i}.txt`,
					mimeType: "text/plain",
					buffer: Buffer.from("My notes"),
				})),
			);
		await expect(sendButton(page)).toBeEnabled();
		await animationsFinished(askDialog(page));
		const dialog = await boxOf(askDialog(page));
		expect(dialog.x).toBeGreaterThanOrEqual(0);
		expect(dialog.y).toBeGreaterThanOrEqual(0);
		expect(dialog.x + dialog.width).toBeLessThanOrEqual(390);
		expect(dialog.y + dialog.height).toBeLessThanOrEqual(600);
		await expect(closeButton(page)).toBeInViewport({ ratio: 1 });
		await sendButton(page).scrollIntoViewIfNeeded();
		await expect(sendButton(page)).toBeInViewport({ ratio: 1 });
	});
});

test.describe("copying", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("copies a paragraph with inline math chosen with a triple click", async ({
		page,
		api,
		llm,
	}) => {
		const { message } = await openReply(page, api, llm);
		const intro = await textPoint(message, "Intro", "start", { center: true });
		await page.mouse.click(intro.x, intro.y, { clickCount: 3 });
		await expect
			.poll(() => selectedText(page))
			.toMatch(/^Intro paragraph with .* here\.$/s);
		await page.keyboard.press("ControlOrMeta+c");
		// KaTeX renders math as MathML and as HTML, and the browser copies the
		// text of both.
		await expect
			.poll(async () => (await clipboardText(page)).replace(/\s+/g, " "))
			.toBe(
				"Intro paragraph with bold words and inline math x 2 + y 2 x 2 +y 2 here.",
			);

		await messageBox(page).click();
		await page.keyboard.press("ControlOrMeta+v");
		await expect(messageBox(page)).toHaveValue(
			/^Intro paragraph with .* here\.$/s,
		);
	});

	test("copies the text of a reply as if it had no source positions", async ({
		page,
		api,
		llm,
	}) => {
		const { message } = await openReply(page, api, llm);
		const text = message.locator("[data-message-text]");
		await expect(text.locator("pre span[style]").first()).toBeVisible();
		const copyAll = async () => {
			await page.evaluate(() => navigator.clipboard.writeText(""));
			await text.evaluate((element) =>
				document.getSelection()?.selectAllChildren(element),
			);
			await page.keyboard.press("ControlOrMeta+c");
			await expect.poll(() => clipboardText(page)).not.toBe("");
			return clipboardText(page);
		};
		const copied = await copyAll();
		expect(copied).toContain("Closing paragraph with several plain words.");
		expect(copied).toContain("Alpha\tOne\nBeta\tTwo");
		expect(copied).toContain("first item\nsecond emphasis item\nthird item");

		// Without the spans that carry the positions of the text.
		const unwrapped = await text.evaluate((element) => {
			const spans = element.querySelectorAll("span[data-source-leaf='text']");
			for (const span of spans) span.replaceWith(...span.childNodes);
			element.normalize();
			return spans.length;
		});
		expect(unwrapped).toBeGreaterThan(10);
		expect(await copyAll()).toBe(copied);
	});
});

test.describe("marks", () => {
	// For the code block's copy button.
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("marks the quote of an aside and opens the aside on click", async ({
		page,
		api,
		llm,
	}) => {
		const quote = "several plain";
		const { message } = await openReply(page, api, llm, REPLY, [
			{ quote, answer: "Aside answer" },
		]);
		const mark = message.getByRole("button", { name: `Aside: ${quote}` });
		await expect(mark).toBeVisible();
		await expect(message.locator("mark")).toHaveText(quote);
		await expect(asidePane(page)).toHaveCount(0);

		await mark.click();
		await expect(
			asideAssistantMessages(page).getByText("Aside answer"),
		).toBeVisible();
		await expect(page).toHaveURL(/[?&]aside=/);
	});

	test("frames a code block in a mark and opens it from the code but not the copy button", async ({
		page,
		api,
		llm,
	}) => {
		const quote = "const answer = 42;";
		const { message } = await openReply(page, api, llm, REPLY, [
			{ quote, answer: "Aside about the code" },
		]);
		const block = message.locator("[data-mark-id]").filter({
			has: page.locator("pre"),
		});
		await expect(block).toHaveCount(1);
		const open = block.getByRole("button", { name: `Aside: ${quote}` });
		await expect(open).toBeVisible();
		const aside = asideAssistantMessages(page).getByText(
			"Aside about the code",
		);

		await block.getByRole("button", { name: "Copy code" }).click();
		await expect(block.getByRole("button", { name: "Copied" })).toBeVisible();
		await nextFrames(page);
		await expect(asidePane(page)).toHaveCount(0);

		await block.locator("pre code").getByText("console").click();
		await expect(aside).toBeVisible();
		await asidePane(page).getByRole("button", { name: "Close aside" }).click();
		await expect(asidePane(page)).toHaveCount(0);

		await open.click();
		await expect(aside).toBeVisible();
	});

	test("shows Ask instead of opening the aside when selecting over a mark", async ({
		page,
		api,
		llm,
	}) => {
		const quote = "Closing paragraph with several plain";
		const { message } = await openReply(page, api, llm, REPLY, [
			{ quote, answer: "Aside answer" },
		]);
		await expect(message.locator("mark")).toHaveText(quote);

		await dragSelect(page, message, "paragraph with several", "several");
		await expect(askButton(page)).toBeVisible();
		await nextFrames(page);
		await expect(asidePane(page)).toHaveCount(0);

		// Pressing inside a selection would drag the selected text.
		await clearSelection(page);
		await dragSelect(page, message, "with several", "words.");
		await expect(askButton(page)).toBeVisible();
		await nextFrames(page);
		await expect(asidePane(page)).toHaveCount(0);
		await askAndExpectQuote(page, "with several plain words.");
	});
});
