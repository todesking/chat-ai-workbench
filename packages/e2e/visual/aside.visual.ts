import type { Locator, Page } from "@playwright/test";
import {
	importConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { openReply, scene } from "../src/scene.ts";
import { dragSelect, nextFrames } from "../src/selection.ts";
import { expectAtEnd, wheel } from "../src/thread-scroll.ts";
import {
	asideAssistantMessages,
	asidePane,
	asideUserMessages,
	askButton,
	askDialog,
	askMessageBox,
	assistantMessages,
	mainThread,
	userMessages,
} from "../src/ui.ts";

function paragraphs(count: number): string {
	return Array.from(
		{ length: count },
		(_, i) =>
			`Paragraph ${i + 1}: the ferries leave the harbour in the morning and in the afternoon, and their number changes with the wind.`,
	).join("\n\n");
}

scene(
	"both-streaming",
	{
		checks: [
			"At the end, each text ends with Generating… and a spinner above the reply's last row, and Stop is in place of Send in both composers.",
			"Scrolled up, the row of each reply is right above the composer of its own thread, with no text showing through or between them.",
			"The two threads are told apart by a line, and nothing of one is over the other.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async (context) => {
		const { api, llm, page, shot } = context;
		const { conversationId, replyId } = await openReply(context, "Hello.", {
			title: "Two threads",
		});
		const mainReply = llm.replyStream();
		await sendMessage(api, conversationId, replyId, "Write a long answer");
		await mainReply.send(paragraphs(30));
		const asideReply = llm.replyStream();
		const aside = await sendAside(
			api,
			conversationId,
			replyId,
			"Hello",
			"Write a long answer here too",
		);
		await asideReply.send(`${paragraphs(20)}\n\n- one\n- two`);
		const leaf = postedMessage(aside, "assistant").id;
		await page.goto(`/c/${conversationId}?aside=${leaf}`);
		await expect(assistantMessages(page).last()).toContainText("Paragraph 30");
		await expect(asideAssistantMessages(page)).toContainText("two");
		await wheel(page, mainThread(page), 10_000);
		await expectAtEnd(mainThread(page));
		await shot("at-end");
		for (const thread of [mainThread(page), asidePane(page)]) {
			await thread.evaluate((e) => e.scrollBy(0, -300));
		}
		await shot("scrolled-up");
		await mainReply.finish();
		await asideReply.finish();
		await waitForConversation(api, conversationId);
	},
);

scene(
	"sheet",
	{
		checks: [
			"The heading with the quote and the close button is whole at the top of the aside, at the end of the long reply and scrolled up, with no text showing through or above it.",
			"The composer is whole at the bottom of the aside, and at the end of the long reply its last row is whole above the composer.",
			"Under the short reply, the composer is at the bottom of the screen with empty space above it.",
		],
		views: ["light-narrow", "dark-narrow"],
	},
	async (context) => {
		const { api, llm, page, shot } = context;
		const { conversationId, replyId } = await openReply(context, "Hello.", {
			title: "An aside over the thread",
		});
		const open = async (question: string, reply: string, end: string) => {
			llm.reply(reply);
			const aside = await sendAside(
				api,
				conversationId,
				replyId,
				"Hello",
				question,
			);
			await waitForConversation(api, conversationId);
			const leaf = postedMessage(aside, "assistant").id;
			await page.goto(`/c/${conversationId}?aside=${leaf}`);
			await expect(asideAssistantMessages(page)).toContainText(end);
		};
		await open("Write a long answer", paragraphs(20), "Paragraph 20");
		await shot("at-end");
		await asidePane(page).evaluate((e) => e.scrollBy(0, -600));
		await shot("scrolled-up");
		await open("Write a short answer", "Hi.", "Hi.");
		await shot("short");
	},
);

// Scrolls the main thread until the selection is at `y`.
async function scrollSelectionTo(page: Page, y: number) {
	await mainThread(page).evaluate((thread, y) => {
		const range = document.getSelection()?.getRangeAt(0);
		if (range === undefined) throw new Error("Nothing is selected");
		thread.scrollTop += range.getBoundingClientRect().top - y;
	}, y);
	await nextFrames(page);
}

scene(
	"ask-button",
	{
		checks: [
			"The Ask button is over the text beside the selection, with a visible border or shadow, and covers none of the selected words.",
			"With the selection under the header or the composer, the button is whole, and it is still recognizable as a button of its own and not as a part of the header or the composer.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot, view } = context;
		const { message } = await openReply(context, paragraphs(40), {
			title: "Ferries",
		});
		await dragSelect(page, message, "Paragraph 20", "leave the harbour");
		await expect(askButton(page)).toBeVisible();
		await shot("beside", { around: [askButton(page)], margin: 120 });
		const header = await mainThread(page).locator("header").boundingBox();
		if (header === null) throw new Error("No header");
		await scrollSelectionTo(page, header.y + header.height - 30);
		await shot("header", {
			around: [mainThread(page).locator("header")],
			margin: 60,
		});
		await scrollSelectionTo(page, view.endsWith("wide") ? 800 : 744);
		await shot("composer", {
			around: [mainThread(page).locator("form")],
			margin: 60,
		});
	},
);

scene(
	"ask-dialog",
	{
		checks: [
			"The dialog is whole and in the middle, over the dimmed page, with its title, its description and its close button apart from each other.",
			"The composer in it looks like the one of the conversation: the text box over a row with the attach button, the preset, the settings and Send, with nothing cut off or overlapping.",
			"In the image opened, the dialog is only as high as the quote and the question need.",
			"In the image long, the names of both files are readable above the text, the end of the question is in view, and the reason of the failure is in red under the composer, within the dialog.",
		],
	},
	async (context) => {
		const { page, shot } = context;
		const { message } = await openReply(context, paragraphs(12), {
			title: "Ferries",
		});
		const ask = async (from: string, to: string) => {
			await mainThread(page).evaluate((e) => e.scrollTo(0, 0));
			await dragSelect(page, message, from, to);
			await askButton(page).click();
			await expect(askMessageBox(page)).toBeFocused();
		};
		await ask("Paragraph 1:", "the harbour");
		await shot("opened");
		await page.keyboard.press("Escape");
		await expect(askDialog(page)).toHaveCount(0);

		await ask("Paragraph 1:", "Paragraph 4: the ferries");
		await askDialog(page)
			.getByLabel("Files to attach")
			.setInputFiles(
				["timetable-of-the-winter.txt", "prices.txt"].map((name) => ({
					name,
					mimeType: "text/plain",
					buffer: Buffer.from("Ferries"),
				})),
			);
		await page.route("**/api/conversations/*/messages", (route) =>
			route.fulfill({
				status: 500,
				json: { error: { code: "internal", message: "The disk is full." } },
			}),
		);
		await askDialog(page).getByRole("button", { name: "Send" }).click();
		await expect(askDialog(page).getByRole("alert")).toBeVisible();
		await askMessageBox(page).focus();
		await shot("long");
	},
);

const MARKED_REPLY = String.raw`The ferries leave **in the morning**, and the last one *at noon*, as a rule.

They wait for the tide when \*needed\*, so $$t = \frac{d}{v} + t_0$$ is a guess, and ${"`departure(day)`"} gives the planned time.

$$
\sum_{k=1}^{n} \frac{x_k^2}{1 + \sqrt{y_k}}
$$

${"```ts"}
const planned = departure(day); // without the tide
const real = planned + wait(tide);
${"```"}

| Ferry | Takes cars |
| --- | --- |
| Kilimanjaro | no, only people and small luggage |
| Azam Sealink | yes |

日本語の文では、**干潮のとき**に船が遅れることがある。`;

const QUOTES = [
	"last one *at noon*, as a rule.\n\nThey wait for the tide",
	String.raw`so $$t = \frac{d}{v} + t_0$$ is a guess, and ${"`departure(day)`"} gives`,
	String.raw`$$
\sum_{k=1}^{n} \frac{x_k^2}{1 + \sqrt{y_k}}
$$`,
	[
		"```ts",
		"const planned = departure(day); // without the tide",
		"const real = planned + wait(tide);",
		"```",
	].join("\n"),
	"only people and small luggage",
	"**干潮のとき**に船が遅れる",
];

scene(
	"marks",
	{
		checks: [
			"The marked parts have a yellow background (of the text's own color scheme), and the text, the formulas and the inline code on it are as readable as the rest.",
			"The mark of two paragraphs covers the end of the first and the start of the second (up to the formula, as the text between has escapes); the displayed formula is marked as a whole.",
			"The code block has a frame in the color of the marks and a speech bubble button at the left of its copy button.",
			"In the image hover the mark under the pointer, in the paragraph under it, is stronger than the others.",
			"In the image focus a ring is around the focused mark, and covers no text.",
		],
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { conversationId } = await importConversation(api, {
			title: "Marks",
			activeLeafKey: "answer",
			messages: [
				{ key: "question", role: "user", content: "How do the ferries run?" },
				{ key: "answer", role: "assistant", content: MARKED_REPLY },
				...QUOTES.map((quote, i) => ({
					key: `aside${i}`,
					parentKey: "answer",
					role: "user" as const,
					content: "What does this mean?",
					aside: { quote },
				})),
			],
		});
		await page.goto(`/c/${conversationId}`);
		const message = assistantMessages(page);
		await expect(
			message.getByRole("button", { name: "6 asides" }),
		).toBeVisible();
		await expect(message.locator("mark").first()).toBeVisible();
		await shot("", { of: message });

		await message
			.locator("mark")
			.filter({ hasText: "They wait for the tide" })
			.hover();
		const paragraphsOnTop = [
			message.locator("p").first(),
			message.locator("p").nth(1),
		];
		await shot("hover", { around: paragraphsOnTop });
		await page.mouse.move(0, 0);
		await message.locator("mark").first().focus();
		// Moving with the keyboard shows the ring.
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await shot("focus", { around: paragraphsOnTop });
		await expect(asidePane(page)).toHaveCount(0);
	},
);

// As when a tablet is turned while a dialog is open, and turned back.
scene(
	"dialog-as-the-width-changes",
	{
		checks: [
			"On the narrower screen (narrowed), the dialog is whole and in the middle, over everything else, and what was typed is in its field.",
			"Behind it, the page is dimmed evenly, and no sheet or second overlay is over the dialog.",
			"Once the dialog is closed (closed), the aside is in a sheet at the right, over the dimmed thread, with its heading and composer whole.",
			"Back on the wide screen (widened), the dialog opened from the sheet is whole and in the middle, and the aside is beside the thread behind it.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async (context) => {
		const { api, llm, page, shot } = context;
		const { conversationId, replyId } = await openReply(context, "Hello.", {
			title: "Turning the tablet",
		});
		llm.reply(paragraphs(3));
		const aside = await sendAside(
			api,
			conversationId,
			replyId,
			"Hello",
			"Why?",
		);
		await waitForConversation(api, conversationId);
		const leaf = postedMessage(aside, "assistant").id;
		const wide = { width: 1180, height: 820 };
		const narrow = { width: 820, height: 1180 };
		await page.setViewportSize(wide);
		await page.goto(`/c/${conversationId}?aside=${leaf}`);
		await expect(asideAssistantMessages(page)).toContainText("Paragraph 3");
		const dialog = page.getByRole("dialog", { name: "Generation settings" });
		const open = async () => {
			await asidePane(page)
				.getByRole("button", { name: "Generation settings" })
				.click();
			await dialog.getByLabel("System prompt").fill("Answer briefly.");
		};
		await open();
		await page.setViewportSize(narrow);
		await shot("narrowed");
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Discard changes" }).click();
		await expect(dialog).toHaveCount(0);
		await shot("closed");
		await open();
		await page.setViewportSize(wide);
		await shot("widened");
	},
);

scene(
	"discard-question",
	{
		checks: [
			"The question is whole and in the middle, over everything else, and its text and both buttons are readable.",
			"Behind it, the edited message is still in its editor, with the changed text, dimmed like the rest.",
			"On the wide screen, the question names both the edited message and the one in the aside; on the narrow one, only the one in the aside.",
		],
	},
	async (context) => {
		const { api, llm, page, shot, view } = context;
		const { conversationId, replyId } = await openReply(context, "Hello.", {
			title: "Unsent edits",
		});
		llm.reply(paragraphs(1));
		await sendAside(api, conversationId, replyId, "Hello", "Why?");
		await waitForConversation(api, conversationId);
		const edit = async (message: Locator) => {
			await message.getByRole("button", { name: "Edit" }).click();
			await message
				.getByRole("textbox", { name: "Edit message" })
				.fill("How do the ferries run in winter?");
		};
		await edit(userMessages(page));
		await page.getByRole("button", { name: "1 aside" }).click();
		await page.getByRole("menuitem").click();
		await edit(asideUserMessages(page));
		if (view.endsWith("wide")) {
			await page.getByRole("link", { name: "New chat" }).click();
		} else {
			await asidePane(page)
				.getByRole("button", { name: "Close aside" })
				.click();
		}
		await expect(
			page.getByRole("dialog", { name: "Discard unsaved changes?" }),
		).toBeVisible();
		await shot("");
	},
);
