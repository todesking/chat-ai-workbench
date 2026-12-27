import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	importConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { nextFrames } from "../src/selection.ts";
import {
	distanceFromEnd,
	distanceFromHeader,
	expectAtEnd,
	expectBelowHeader,
	settledScrollTop,
	wheel,
} from "../src/thread-scroll.ts";
import {
	assistantMessages,
	chooseRegenerate,
	mainThread,
	projectsSection,
	send,
	sidebar,
	userMessages,
} from "../src/ui.ts";

const LAST_REPLY =
	"section[aria-label='Main thread'] article:nth-last-of-type(1)";

function paragraphs(from: number, to: number): string {
	let text = "";
	for (let n = from; n <= to; n++) {
		text += `Paragraph ${n} ${"goes on with more words to wrap over several lines of the thread, ".repeat(6)}\n\n`;
	}
	return text;
}

type Messages = Parameters<typeof importConversation>[1]["messages"];

// Two rounds of a question and a reply, the last one being `last`.
function rounds(last: string, first = paragraphs(1, 8)): Messages {
	return [
		{ key: "q1", role: "user", content: "First question" },
		{ key: "a1", role: "assistant", content: first },
		{ key: "q2", role: "user", content: "Second question" },
		{ key: "a2", role: "assistant", content: last },
	];
}

async function openFromSidebar(page: Page, title: string): Promise<void> {
	await sidebar(page).getByRole("link", { name: title }).click();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
}

test("opens a conversation at the start of its last reply", async ({
	page,
	api,
}) => {
	const { conversationId: id } = await importConversation(api, {
		title: "Long",
		messages: rounds(paragraphs(1, 20)),
	});
	await page.goto("/");
	const reply = assistantMessages(page).last();

	await test.step("from the sidebar, in every frame", async () => {
		await expect(
			sidebar(page).getByRole("link", { name: "Long" }),
		).toBeVisible();
		const stopRecording = await recordFrames(page, LAST_REPLY);
		await openFromSidebar(page, "Long");
		await expect(reply).toContainText("Paragraph 20 ");
		await expectBelowHeader(page, reply);
		await page.evaluate(() => document.fonts.ready);
		const tops = (await stopRecording()).map((frame) => frame.top);
		const box = await reply.boundingBox();
		expect(tops.length).toBeGreaterThan(0);
		for (const top of tops) {
			expect(Math.abs(top - (box?.y ?? 0))).toBeLessThanOrEqual(2);
		}
		await expectBelowHeader(page, reply);
	});

	await test.step("from its URL", async () => {
		await page.goto(`/c/${id}`);
		await expect(reply).toContainText("Paragraph 20 ");
		await expectBelowHeader(page, reply);
	});

	await test.step("reloaded elsewhere in the thread", async () => {
		await wheel(page, mainThread(page), 5000);
		await expectAtEnd(mainThread(page));
		await page.reload();
		await expect(reply).toContainText("Paragraph 20 ");
		await expectBelowHeader(page, reply);
	});
});

test("opens a conversation at its end when its last reply is short", async ({
	page,
	api,
}) => {
	const { conversationId: id } = await importConversation(api, {
		title: "Short",
		messages: rounds("A short answer."),
	});
	await page.goto(`/c/${id}`);
	await expect(assistantMessages(page).last()).toContainText("A short answer.");
	await expectAtEnd(mainThread(page));
	expect(await settledScrollTop(mainThread(page))).toBeGreaterThan(100);
});

test("opens a conversation at its end when its last message is the user's", async ({
	page,
	api,
}) => {
	const { conversationId: id } = await importConversation(api, {
		title: "Unanswered",
		messages: [
			...rounds(paragraphs(1, 20)),
			{ key: "q3", role: "user", content: paragraphs(1, 20) },
		],
	});
	await page.goto(`/c/${id}`);
	await expect(userMessages(page).last()).toContainText("Paragraph 20 ");
	await expectAtEnd(mainThread(page));
	expect(
		await distanceFromHeader(page, userMessages(page).last()),
	).toBeLessThan(-100);
});

test("keeps the last reply's start in place as diagrams and code are drawn late", async ({
	page,
	api,
}) => {
	const chain = Array.from({ length: 8 }, (_, i) => `  n${i} --> n${i + 1}\n`);
	const late = `\`\`\`mermaid\nflowchart TD\n${chain.join("")}\`\`\`\n\n\`\`\`ts\nconst value = compute(1);\n\`\`\`\n\n`;
	await importConversation(api, {
		title: "Plain",
		messages: rounds("Plain answer.", "Another."),
	});
	await importConversation(api, {
		title: "Drawings",
		messages: rounds(
			`${late}${paragraphs(1, 12)}`,
			`${late}${paragraphs(1, 3)}`,
		),
	});
	await page.goto("/");
	// Loads all that text needs, before the scripts of diagrams are held.
	await openFromSidebar(page, "Plain");
	await expect(assistantMessages(page).last()).toContainText("Plain answer.");
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(/\/assets\/[^/]+\.js$/, async (route) => {
		await released;
		await route.continue();
	});

	await openFromSidebar(page, "Drawings");
	const main = mainThread(page);
	const reply = assistantMessages(page).last();
	await expect(main.getByText("Drawing the diagram…")).toHaveCount(2);
	await expectBelowHeader(page, reply);
	const heightBefore = await main.evaluate((e) => e.scrollHeight);
	const topBefore = await settledScrollTop(main);
	const stopRecording = await recordFrames(page, LAST_REPLY);

	release();
	await expect(main.locator("[data-mermaid-diagram] svg")).toHaveCount(2);
	await expect(main.locator("pre.shiki:has(span[style])")).toHaveCount(2);
	expect(await main.evaluate((e) => e.scrollHeight)).toBeGreaterThan(
		heightBefore + 400,
	);
	// The first diagram is above the reply.
	expect(await settledScrollTop(main)).toBeGreaterThan(topBefore + 200);
	await expectBelowHeader(page, reply);
	const tops = (await stopRecording()).map((frame) => frame.top);
	for (const top of tops) {
		expect(Math.abs(top - (tops[0] ?? 0))).toBeLessThanOrEqual(2);
	}
});

test("stays at the start of a reply being generated until scrolled to the end", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await createConversation(api, { title: "Running" });
	llm.reply(paragraphs(1, 8));
	const posted = await sendMessage(api, id, null, "First question");
	await waitForConversation(api, id);
	const stream = llm.replyStream();
	await sendMessage(
		api,
		id,
		postedMessage(posted, "assistant").id,
		"Second question",
	);
	await stream.send("## The answer\n\n");
	await page.goto(`/c/${id}`);
	const main = mainThread(page);
	const reply = assistantMessages(page).last();
	await expect(reply).toContainText("The answer");

	// Too short to bring its start up to the header at first.
	await expectAtEnd(main);
	expect(await distanceFromHeader(page, reply)).toBeGreaterThan(100);
	for (let n = 1; n <= 12; n++) {
		await stream.send(paragraphs(n, n));
		await expect(reply).toContainText(`Paragraph ${n} `);
	}
	await expectBelowHeader(page, reply);
	expect(await distanceFromEnd(main)).toBeGreaterThan(300);

	const top = await settledScrollTop(main);
	await stream.send(paragraphs(13, 14));
	await expect(reply).toContainText("Paragraph 14 ");
	expect(await settledScrollTop(main)).toBe(top);
	await expectBelowHeader(page, reply);

	await wheel(page, main, 5000);
	await expectAtEnd(main);
	for (let n = 15; n <= 18; n++) {
		await stream.send(paragraphs(n, n));
		await expect(reply).toContainText(`Paragraph ${n} `);
		await expectAtEnd(main);
	}
	await stream.finish();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expectAtEnd(main);
});

test("goes to the end when sending, regenerating or showing a longer branch after opening", async ({
	page,
	api,
	llm,
}) => {
	const { conversationId: id } = await importConversation(api, {
		title: "Branches",
		messages: [
			...rounds(paragraphs(1, 20)),
			{ key: "q3", role: "user", content: "Third question" },
			{ key: "a3", role: "assistant", content: paragraphs(1, 12) },
			{
				key: "b2",
				parentKey: "q2",
				role: "assistant",
				content: paragraphs(21, 40),
			},
		],
	});
	const main = mainThread(page);
	const reply = assistantMessages(page).last();
	const open = async () => {
		await page.goto(`/c/${id}`);
		await expect(reply).toContainText("Paragraph 40 ");
		await expectBelowHeader(page, reply);
	};
	const followNextReply = () => {
		const stream = llm.replyStream();
		return async () => {
			for (let n = 51; n <= 58; n++) {
				await stream.send(paragraphs(n, n));
				await expect(reply).toContainText(`Paragraph ${n} `);
				await expectAtEnd(main);
			}
			await stream.finish();
			await expect(reply).toHaveAttribute("aria-busy", "false");
			await expectAtEnd(main);
		};
	};

	await open();
	await test.step("showing a longer branch", async () => {
		await reply.getByRole("button", { name: "Previous version" }).click();
		await expect(userMessages(page).last()).toContainText("Third question");
		await expectAtEnd(main);
		await assistantMessages(page)
			.nth(1)
			.getByRole("button", { name: "Next version" })
			.click();
		await expect(reply).toContainText("Paragraph 40 ");
	});

	await open();
	await test.step("regenerating", async () => {
		const follow = followNextReply();
		await chooseRegenerate(page, reply);
		await follow();
	});

	await page.reload();
	await expect(reply).toContainText("Paragraph 58 ");
	await expectBelowHeader(page, reply);
	await test.step("sending", async () => {
		const follow = followNextReply();
		await send(page, "One more question");
		await follow();
	});
});

for (const from of ["home page", "project page"] as const) {
	test(`follows the end of the first reply when sent from the ${from}`, async ({
		page,
		api,
		llm,
	}) => {
		await importConversation(api, {
			title: "Other",
			messages: rounds("Other answer."),
		});
		if (from === "project page") await createProject(api, "Atlas");
		await page.goto("/");
		if (from === "project page") {
			await projectsSection(page)
				.getByRole("link", { name: "Atlas", exact: true })
				.click();
			await expect(page.getByRole("heading", { level: 1 })).toHaveText("Atlas");
		}
		const stream = llm.replyStream();
		llm.title("New chat");
		await send(page, "Write a long answer");
		const main = mainThread(page);
		const reply = assistantMessages(page).last();
		for (let n = 1; n <= 12; n++) {
			await stream.send(paragraphs(n, n));
			await expect(reply).toContainText(`Paragraph ${n} `);
			await expectAtEnd(main);
		}
		expect(await distanceFromHeader(page, reply)).toBeLessThan(-500);
		await stream.finish();
		await expect(reply).toHaveAttribute("aria-busy", "false");
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"New chat",
		);
		await expectAtEnd(main);

		// Opened like any other conversation from then on.
		await page.reload();
		await expect(reply).toContainText("Paragraph 12 ");
		await expectBelowHeader(page, reply);
		await openFromSidebar(page, "Other");
		await openFromSidebar(page, "New chat");
		await expectBelowHeader(page, reply);
	});
}

test("adds no history entry for the link of the conversation just started", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await createProject(api, "Atlas");
	await page.goto(`/p/${id}`);
	llm.reply(paragraphs(1, 12));
	llm.title("New chat");
	await send(page, "Write a long answer");
	const main = mainThread(page);
	await expect(assistantMessages(page)).toContainText("Paragraph 12 ");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("New chat");
	await expectAtEnd(main);
	const url = page.url();
	const entries = () => page.evaluate(() => history.length);
	const before = await entries();

	await openFromSidebar(page, "New chat");
	await nextFrames(page);
	expect(await entries()).toBe(before);
	await page.goBack();
	await expect(page).toHaveURL(`/p/${id}`);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Atlas");
	await page.goForward();
	await expect(page).toHaveURL(url);
	await expect(assistantMessages(page)).toContainText("Paragraph 12 ");
	await expectAtEnd(main);
});

for (const [first, last] of [
	["Other", 20],
	["New chat", 12],
] as const) {
	test(`opens "${first}" at its last reply after staying on a project's page when sending`, async ({
		page,
		api,
		llm,
	}) => {
		await importConversation(api, {
			title: "Other",
			messages: rounds(paragraphs(1, 20)),
		});
		const { id } = await createProject(api, "Atlas");
		await page.goto(`/p/${id}?tab=system-prompt`);
		const instructions = page.getByRole("textbox", { name: "Instructions" });
		await instructions.fill("Be brief.");
		llm.reply(paragraphs(1, 12));
		llm.title("New chat");
		await send(page, "Write a long answer");
		await page.getByRole("button", { name: "Keep editing" }).click();
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Unsaved changes")).toHaveCount(0);
		await expect(
			sidebar(page).getByRole("link", { name: "New chat in project Atlas" }),
		).toBeVisible();

		await openFromSidebar(page, first);
		const reply = assistantMessages(page).last();
		await expect(reply).toContainText(`Paragraph ${last} `);
		await expectBelowHeader(page, reply);
	});
}

test("opens at a reply that the page did not know of yet", async ({
	page,
	api,
	llm,
}) => {
	await importConversation(api, {
		title: "Other",
		messages: rounds("Other answer."),
	});
	const { conversationId: id, messageIds } = await importConversation(api, {
		title: "Long",
		messages: rounds(paragraphs(1, 12)),
	});
	await page.goto(`/c/${id}`);
	const replies = assistantMessages(page);
	await expect(replies).toHaveCount(2);
	await openFromSidebar(page, "Other");

	llm.reply(paragraphs(21, 40));
	await sendMessage(api, id, messageIds.a2 ?? null, "Third question");
	await waitForConversation(api, id);
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(`**/api/conversations/${id}`, async (route) => {
		await released;
		await route.continue();
	});
	await openFromSidebar(page, "Long");
	await expect(replies).toHaveCount(2);
	await expectBelowHeader(page, replies.last());
	release();
	await expect(replies).toHaveCount(3);
	await expect(replies.last()).toContainText("Paragraph 40 ");
	await expectBelowHeader(page, replies.last());
});

// In the view, with nothing such as the composer over it.
async function expectUncovered(target: Locator): Promise<void> {
	await expect(target).toBeInViewport({ ratio: 1 });
	await expect
		.poll(() =>
			target.evaluate((e) => {
				const { x, y, width, height } = e.getBoundingClientRect();
				const top = document.elementFromPoint(x + width / 2, y + height / 2);
				return e.contains(top);
			}),
		)
		.toBe(true);
}

for (const outcome of ["Failed", "Aborted"] as const) {
	test(`shows "${outcome}" above the composer when opening at a long reply that ended so`, async ({
		page,
		api,
		llm,
	}) => {
		await importConversation(api, {
			title: "Other",
			messages: rounds("Other answer."),
		});
		const { conversationId: id, messageIds } = await importConversation(api, {
			title: "Long",
			messages: rounds(paragraphs(1, 8)),
		});
		const stream = llm.replyStream();
		const { generation } = await sendMessage(
			api,
			id,
			messageIds.a2 ?? null,
			"Third question",
		);
		await stream.send(paragraphs(21, 40));
		await page.goto(`/c/${id}`);
		const reply = assistantMessages(page).last();
		const lastParagraph = reply.getByText(/^Paragraph 40 /);
		const outcomeText = reply.getByText(outcome, { exact: true });
		const expectShown = async () => {
			await expectBelowHeader(page, reply);
			await expect(lastParagraph).not.toBeInViewport();
			await expectUncovered(outcomeText);
		};
		await expect(lastParagraph).toBeAttached();
		await openFromSidebar(page, "Other");
		await expect(reply).toContainText("Other answer.");

		if (outcome === "Failed") await stream.abort();
		else {
			await api.api.generations[":id"].abort.$post({
				param: { id: generation?.id ?? "" },
			});
		}
		await waitForConversation(api, id);

		await test.step("from what the page had while it was generated", async () => {
			let release = () => {};
			const released = new Promise<void>((resolve) => {
				release = resolve;
			});
			await page.route(`**/api/conversations/${id}`, async (route) => {
				await released;
				await route.continue();
			});
			await openFromSidebar(page, "Long");
			await expect(lastParagraph).toBeAttached();
			await expectBelowHeader(page, reply);
			release();
			await expectShown();
		});

		await test.step("not known to the page before", async () => {
			await page.goto("/");
			await openFromSidebar(page, "Long");
			await expect(lastParagraph).toBeAttached();
			await expectShown();
		});
	});
}

test("opens at the last reply beside a search hit in an aside", async ({
	page,
	api,
}) => {
	const { conversationId: id, messageIds } = await importConversation(api, {
		title: "Asides",
		messages: [
			...rounds(paragraphs(1, 20)),
			{
				key: "aside",
				parentKey: "a1",
				role: "user",
				content: "What is a zebra?",
				aside: { quote: "Paragraph 1" },
			},
			{ key: "aside-reply", role: "assistant", content: "An animal." },
		],
		activeLeafKey: "a2",
	});
	const hit = messageIds["aside-reply"];
	await page.goto(`/c/${id}?aside=${hit}&hit=${hit}&q=animal`);
	await expect(page.getByText("An animal.")).toBeInViewport();
	await expectBelowHeader(page, assistantMessages(page).last());
});

// Opened by a link to a highlight, the browser itself scrolls to the text.
test.describe("opened by a link to a text in an earlier reply", () => {
	const FIRST = `${paragraphs(1, 6)}The highest mountain is Kilimanjaro.\n\n${paragraphs(7, 12)}`;

	function linked(page: Page): Locator {
		return mainThread(page).getByText("The highest mountain is Kilimanjaro.");
	}

	async function openLink(page: Page, id: string): Promise<void> {
		await page.goto(`/c/${id}#:~:text=Kilimanjaro`);
		await expect(linked(page)).toBeInViewport({ ratio: 1 });
	}

	test("stays at the text as the window changes size", async ({
		page,
		api,
	}) => {
		const { conversationId: id } = await importConversation(api, {
			title: "Mountains",
			messages: rounds(paragraphs(21, 40), FIRST),
		});
		await openLink(page, id);
		for (const size of [
			{ width: 1280, height: 640 },
			{ width: 1100, height: 640 },
			{ width: 1280, height: 720 },
		]) {
			await page.setViewportSize(size);
			await nextFrames(page);
			await settledScrollTop(mainThread(page));
			await expect(linked(page)).toBeInViewport({ ratio: 1 });
		}
	});

	test("stays at the text while the last reply is generated", async ({
		page,
		api,
		llm,
	}) => {
		const { conversationId: id, messageIds } = await importConversation(api, {
			title: "Mountains",
			messages: rounds(paragraphs(21, 24), FIRST),
		});
		const stream = llm.replyStream();
		await sendMessage(api, id, messageIds.a2 ?? null, "Third question");
		await stream.send(paragraphs(41, 50));
		await openLink(page, id);
		const reply = assistantMessages(page).last();
		await expect(reply).toContainText("Paragraph 50 ");
		const top = await settledScrollTop(mainThread(page));
		for (let n = 51; n <= 54; n++) {
			await stream.send(paragraphs(n, n));
			await expect(reply).toContainText(`Paragraph ${n} `);
			expect(await settledScrollTop(mainThread(page))).toBe(top);
			await expect(linked(page)).toBeInViewport({ ratio: 1 });
		}
		await stream.finish();
		await expect(reply).toHaveAttribute("aria-busy", "false");
		await expect(linked(page)).toBeInViewport({ ratio: 1 });
	});
});
