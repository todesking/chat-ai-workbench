import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	getConversation,
	importConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { nextFrames } from "../src/selection.ts";
import { settledScrollTop, wheel } from "../src/thread-scroll.ts";
import {
	animationsFinished,
	assistantMessages,
	chooseConversationAction,
	closeMenusSlowly,
	composer,
	conversationActions,
	mainThread,
	messageBox,
	send,
	sidebar,
} from "../src/ui.ts";

function heading(page: Page, name: string) {
	return page.getByRole("heading", { level: 1, name, exact: true });
}

test("stops a streaming reply where it is", async ({ page, llm }) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Count slowly");
	await reply.send("One, two,");
	const message = assistantMessages(page);
	await expect(message.getByText("One, two,")).toBeVisible();

	await composer(page).getByRole("button", { name: "Stop" }).click();
	await expect(message.getByText("Aborted")).toBeVisible();
	await expect(
		composer(page).getByRole("button", { name: "Send" }),
	).toBeVisible();
	// Chunks that the model still sends are dropped.
	await reply.send(" three");

	await page.reload();
	await expect(assistantMessages(page).getByText("Aborted")).toBeVisible();
	await expect(
		assistantMessages(page).getByText("One, two,", { exact: true }),
	).toBeVisible();
	await expect(page.getByText("three")).toHaveCount(0);
});

test("shows the rest of a reply after the page is left and reopened", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Tell me a story");
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	const url = page.url();
	await reply.send("Once upon a time,");
	await expect(page.getByText("Once upon a time,")).toBeVisible();

	// Another page of the app, then back.
	await page.getByRole("link", { name: "New chat" }).click();
	await expect(heading(page, "New chat")).toBeVisible();
	await reply.send(" there was a fox.");
	await page.goBack();
	await expect(
		page.getByText("Once upon a time, there was a fox."),
	).toBeVisible();

	// The app unloaded and opened again. (A new tab would need a second
	// renderer, which the single-process browser of the agent sandbox cannot
	// start.)
	await page.goto("about:blank");
	await reply.send(" The fox ran.");
	await page.goto(url);
	await expect(
		page.getByText("Once upon a time, there was a fox. The fox ran."),
	).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "true");
	await reply.send(" The end.");
	await expect(page.getByText(/The fox ran\. The end\.$/)).toBeVisible();
	await reply.finish();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(
		composer(page).getByRole("button", { name: "Send" }),
	).toBeVisible();
});

test("titles a new conversation in the sidebar and the header", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	const title = llm.titleStream();
	await page.goto("/");
	await send(page, "Plan a trip to Kyoto");
	await reply.send("Visit the temples.");
	// Ends the reply through the stream that the page follows.
	await expect(page.getByText("Visit the temples.")).toBeVisible();
	await reply.finish();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(heading(page, "New conversation")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "New conversation" }),
	).toBeVisible();

	await title.send("Trip to Kyoto");
	await title.finish();
	await expect(heading(page, "Trip to Kyoto")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "Trip to Kyoto" }),
	).toBeVisible();
});

for (const [screen, width] of [
	["wide", 1280],
	["narrow", 390],
	["very narrow", 320],
] as const) {
	test(`keeps the header's icons and menu whole beside long names on a ${screen} screen`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		const project = await createProject(api, "Field notes ".repeat(12).trim());
		const { id } = await createConversation(api, {
			title: "How do the ferries run in the rainy season? ".repeat(4).trim(),
			projectId: project.id,
		});
		await page.goto(`/c/${id}`);
		const header = mainThread(page).locator("header");
		const crumb = header.getByRole("link", { name: project.name });
		await expect(crumb).toBeVisible();
		const name = crumb.getByText(project.name);
		const title = header.getByRole("heading", { level: 1 });
		const toc = header.getByRole("button", { name: "Table of contents" });
		const generations = header.getByRole("button", { name: "Generations" });
		for (const cut of [name, title]) {
			expect(
				await cut.evaluate((e) => e.scrollWidth - e.clientWidth),
			).toBeGreaterThan(0);
		}

		const rect = async (locator: Locator) => {
			const box = await locator.boundingBox();
			if (box === null) throw new Error("Not visible");
			return { ...box, right: box.x + box.width };
		};
		const folder = await rect(crumb.locator("svg"));
		expect([folder.width, folder.height]).toEqual([16, 16]);
		const tocBox = await rect(toc);
		const generationsBox = await rect(generations);
		const actionsBox = await rect(conversationActions(page));
		for (const box of [tocBox, generationsBox, actionsBox]) {
			expect([box.width, box.height]).toEqual([28, 28]);
		}
		const nameBox = await rect(name);
		const titleBox = await rect(title);
		expect(folder.right).toBeLessThan(nameBox.x);
		expect(nameBox.right).toBeLessThan(titleBox.x);
		expect(titleBox.right).toBeLessThan(tocBox.x);
		expect(generationsBox.x - tocBox.right).toBeCloseTo(4, 1);
		expect(actionsBox.x - generationsBox.right).toBeCloseTo(4, 1);
		expect(actionsBox.right).toBeLessThanOrEqual(width);

		await conversationActions(page).click();
		const menu = page.getByRole("menu");
		await expect(menu).toBeVisible();
		await animationsFinished(menu);
		const menuBox = await rect(menu);
		expect(menuBox.x).toBeGreaterThanOrEqual(0);
		expect(menuBox.right).toBeCloseTo(actionsBox.right, 0);
		expect(menuBox.y).toBeGreaterThanOrEqual(actionsBox.y + actionsBox.height);
	});
}

test("a reply fades out above its last row, but not at its end", async ({
	page,
	api,
}) => {
	const { conversationId } = await importConversation(api, {
		title: "Ferries",
		messages: [
			{ key: "question", role: "user", content: "When do they leave?" },
			{
				key: "answer",
				role: "assistant",
				content: `${"The ferries leave in the morning.\n\n".repeat(40)}The end.`,
			},
		],
	});
	await page.goto(`/c/${conversationId}`);
	const main = mainThread(page);
	const row = main.locator(".sticky-above-composer");
	await expect(row).toBeVisible();
	const fade = await row.evaluate((e) => {
		const { bottom, height } = getComputedStyle(e, "::before");
		return {
			bottom: Number.parseFloat(bottom),
			height: Number.parseFloat(height),
			rowHeight: e.getBoundingClientRect().height,
		};
	});
	expect(fade.bottom).toBeCloseTo(fade.rowHeight, 1);
	expect(fade.height).toBe(16);

	await wheel(page, main, 10_000);
	await settledScrollTop(main);
	const end = await main.getByText("The end.").boundingBox();
	const rowBox = await row.boundingBox();
	if (end === null || rowBox === null) throw new Error("Not visible");
	expect(rowBox.y - end.y - end.height).toBeGreaterThanOrEqual(fade.height);
});

for (const width of [1280, 390]) {
	test(`the thread fades out below its header on a screen ${width}px wide`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width, height: 700 });
		const text = "The ferries leave in the morning. ".repeat(8).trim();
		const { conversationId } = await importConversation(api, {
			title: "Ferries",
			messages: [
				{ key: "question", role: "user", content: "When do they leave?" },
				{
					key: "answer",
					role: "assistant",
					content: `${`${text}\n\n`.repeat(6)}[The timetable](https://example.com/timetable)\n\n${`${text}\n\n`.repeat(12)}`,
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const main = mainThread(page);
		const link = main.getByRole("link", { name: "The timetable" });
		await expect(link).toBeVisible();
		const rect = async (locator: Locator) => {
			const box = await locator.boundingBox();
			if (box === null) throw new Error("Not visible");
			return { ...box, bottom: box.y + box.height };
		};
		const header = main.locator("header");
		const box = await rect(header);
		const content = await rect(header.locator("> div"));
		expect(content.y - box.y).toBe(12);
		expect(box.bottom - content.bottom).toBe(12);

		// The fade is right below the header, and not part of its height.
		const fade = await header.evaluate((e) => {
			const { top, height } = getComputedStyle(e, "::after");
			return {
				top: Number.parseFloat(top),
				height: Number.parseFloat(height),
				headerHeight: Number.parseFloat(
					getComputedStyle(e).getPropertyValue("--thread-header-height"),
				),
			};
		});
		expect(fade.top).toBeCloseTo(box.height, 1);
		expect(fade.height).toBe(16);
		expect(fade.headerHeight).toBeCloseTo(box.height, 1);

		await wheel(page, main, -10_000);
		await settledScrollTop(main);
		expect(await main.evaluate((e) => e.scrollTop)).toBe(0);
		const question = await rect(main.getByText("When do they leave?"));
		expect(question.y).toBeGreaterThanOrEqual(box.bottom + fade.height);

		// What is under the fade can be clicked.
		await main.evaluate(
			(e, by) => e.scrollBy(0, by),
			(await rect(link)).y - box.bottom - 2,
		);
		await settledScrollTop(main);
		const target = await rect(link);
		expect(target.y).toBeGreaterThanOrEqual(box.bottom);
		expect(target.y).toBeLessThan(box.bottom + 4);
		const clicked = page.evaluate(
			() =>
				new Promise<string | undefined>((resolve) => {
					document.addEventListener(
						"click",
						(event) => {
							event.preventDefault();
							const { target } = event;
							resolve(
								target instanceof Element
									? target.closest("a")?.href
									: undefined,
							);
						},
						{ capture: true, once: true },
					);
				}),
		);
		await nextFrames(page);
		await page.mouse.click(target.x + 10, box.bottom + 8);
		expect(await clicked).toBe("https://example.com/timetable");
	});
}

test("titles a new conversation whose reply comes at once", async ({
	page,
	llm,
}) => {
	llm.reply("Right away.");
	const title = llm.titleStream();
	await page.goto("/");
	await send(page, "Answer quickly");
	await expect(assistantMessages(page).getByText("Right away.")).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(heading(page, "New conversation")).toBeVisible();

	await title.send("Quick answer");
	await title.finish();
	await expect(heading(page, "Quick answer")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "Quick answer" }),
	).toBeVisible();
});

test("names the browser tab after the conversation shown", async ({
	page,
	api,
	llm,
}) => {
	await createConversation(api, { title: "Old chat" });
	await page.goto("/");
	await expect(page).toHaveTitle("Chat AI Workbench");
	const title = llm.titleStream();
	await send(page, "Plan a trip to Kyoto");
	await expect(page).toHaveTitle("New conversation - Chat AI Workbench");
	await title.send("Trip to Kyoto");
	await title.finish();
	await expect(page).toHaveTitle("Trip to Kyoto - Chat AI Workbench");

	await sidebar(page).getByRole("link", { name: "Old chat" }).click();
	await expect(page).toHaveTitle("Old chat - Chat AI Workbench");
	await page.goBack();
	await expect(page).toHaveTitle("Trip to Kyoto - Chat AI Workbench");
	await page.getByRole("link", { name: "New chat" }).click();
	await expect(page).toHaveTitle("Chat AI Workbench");
});

test("names the browser tab after the title that comes while the page is hidden", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	const title = llm.titleStream();
	await page.goto("/");
	await messageBox(page).fill("Where to go?");
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page).toHaveTitle("New conversation - Chat AI Workbench");
	await reply.send("To Kyoto");
	await expect(page.getByText("To Kyoto")).toBeVisible();

	// The headless browser never hides a page by itself.
	await page.evaluate(() => {
		Object.defineProperty(document, "visibilityState", { value: "hidden" });
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await reply.finish();
	// Else the refetch at the reply's end could bring the title.
	await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
	await title.send("Trip to Kyoto");
	await title.finish();
	await expect(page).toHaveTitle("Trip to Kyoto - Chat AI Workbench");
});

test("does not keep fetching a conversation that got no title", async ({
	page,
	api,
	llm,
}) => {
	llm.titleError(400, "The title model refused");
	const conversation = await createConversation(api);
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id);
	await expect.poll(() => llm.requestsOf("title").length).toBe(1);

	// The page's timers run only when told to.
	await page.clock.install();
	const requests: string[] = [];
	page.on("request", (request) => {
		const { pathname } = new URL(request.url());
		if (pathname.startsWith("/api/")) requests.push(pathname);
	});
	await page.goto(`/c/${conversation.id}`);
	await expect(heading(page, "New conversation")).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(
		composer(page).getByRole("button", { name: "Preset", exact: true }),
	).toBeVisible();
	// Lets what the page fetches on opening (and again for the "seen" event)
	// come to its end.
	await page.clock.runFor(5000);
	await page.waitForLoadState("load");
	await expect
		.poll(async () => {
			const before = requests.length;
			await page.clock.runFor(1000);
			return requests.length - before;
		})
		.toBe(0);

	const before = requests.length;
	await page.clock.runFor(120_000);
	// By the time a request made now is answered, earlier ones are recorded.
	await page.evaluate(() => fetch("/api/health?last"));
	expect(requests.slice(before)).toEqual(["/api/health"]);
});

test("marks a reply generated in another conversation in the sidebar", async ({
	page,
	api,
	llm,
}) => {
	const other = await createConversation(api, { title: "Other chat" });
	const story = await createConversation(api, { title: "Long story" });
	const link = (name: string) =>
		sidebar(page).getByRole("link", { name, exact: true });
	const reply = llm.replyStream();
	await page.goto(`/c/${story.id}`);
	await send(page, "Tell me a story");
	await reply.send("Once upon a time,");
	await expect(page.getByText("Once upon a time,")).toBeVisible();

	await link("Other chat").click();
	await expect(heading(page, "Other chat")).toBeVisible();
	await expect(link("Generating Long story")).toBeVisible();

	await reply.send(" there was a fox.");
	await reply.finish();
	await expect(link("New reply Long story")).toBeVisible();
	await expect(link("Other chat")).toBeVisible();

	await link("New reply Long story").click();
	await expect(
		page.getByText("Once upon a time, there was a fox."),
	).toBeVisible();
	await expect(link("Long story")).toBeVisible();
	// Seen on the server too: leaving it again shows no mark.
	await link("Other chat").click();
	await expect(heading(page, "Other chat")).toBeVisible();
	await page.reload();
	await expect(link("Other chat")).toBeVisible();
	await expect(link("Long story")).toBeVisible();
	expect((await getConversation(api, other.id)).unseenResult).toBeNull();
});

test("shows no unseen mark for the open conversation while its reply ends", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Open chat" });
	const reply = llm.replyStream();
	await page.goto(`/c/${conversation.id}`);
	await send(page, "Tell me a story");
	await reply.send("Once upon a time.");
	await expect(page.getByText("Once upon a time.")).toBeVisible();
	const list = sidebar(page);
	await expect(
		list.getByRole("link", { name: "Generating Open chat", exact: true }),
	).toBeVisible();

	const stopRecording = await recordFrames(
		page,
		`a[href="/c/${conversation.id}"]`,
	);
	// The list is fetched again when the reply ends, and once more when the
	// conversation has been marked seen after that.
	let seen = false;
	let listedAfterSeen = 0;
	page.on("response", (response) => {
		if (response.url().endsWith("/seen")) seen = true;
		else if (seen && /\/api\/conversations\?/.test(response.url())) {
			listedAfterSeen++;
		}
	});
	await reply.finish();
	await expect.poll(() => listedAfterSeen).toBeGreaterThan(0);
	await expect(
		list.getByRole("link", { name: "Open chat", exact: true }),
	).toBeVisible();
	const shown = (await stopRecording()).map((frame) => frame.text);
	expect(shown.filter((text, i) => text !== shown[i - 1])).toEqual([
		"Generating Open chat",
		"Open chat",
	]);
});

test("shows changes made by another client", async ({ page, api, llm }) => {
	const open = await createConversation(api, { title: "Open chat" });
	const other = await createConversation(api, { title: "Other chat" });
	const link = (name: string) =>
		sidebar(page).getByRole("link", { name, exact: true });
	await page.goto(`/c/${open.id}`);
	await expect(heading(page, "Open chat")).toBeVisible();
	await expect(link("Other chat")).toBeVisible();

	await api.api.conversations[":id"].$patch({
		param: { id: open.id },
		json: { title: "Renamed chat" },
	});
	await expect(heading(page, "Renamed chat")).toBeVisible();
	await expect(link("Renamed chat")).toBeVisible();

	const reply = llm.replyStream();
	await sendMessage(api, other.id, null, "Asked elsewhere");
	await expect(link("Generating Other chat")).toBeVisible();
	await reply.send("Answered elsewhere");
	await reply.finish();
	await expect(link("New reply Other chat")).toBeVisible();

	// The open conversation shows the messages and is marked seen.
	llm.reply("Answered here");
	await sendMessage(api, open.id, null, "Asked here");
	await expect(
		assistantMessages(page).getByText("Answered here"),
	).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await expect(link("Renamed chat")).toBeVisible();
	await expect
		.poll(async () => (await getConversation(api, open.id)).unseenResult)
		.toBeNull();
});

test("keeps the title typed while the menu that opened the dialog is closing", async ({
	page,
	api,
}) => {
	const { id } = await createConversation(api, { title: "Roses" });
	await page.goto("/");
	await expect(
		sidebar(page).getByRole("link", { name: "Roses" }),
	).toBeVisible();
	await closeMenusSlowly(page);
	const menu = page.locator("[data-slot=dropdown-menu-content]");
	const dialog = page.getByRole("dialog", { name: "Rename conversation" });
	const box = dialog.getByRole("textbox", { name: "Title" });

	// The second time as the first, the title is selected when the dialog
	// opens, so that typing replaces it, and never again after that.
	let current = "Roses";
	for (const [first, rest] of [
		["Pruning", " roses"],
		["Watering", " tulips"],
	] as const) {
		await chooseConversationAction(page, current, "Rename…");
		await expect(box).toBeFocused();
		await page.keyboard.type(first);
		await expect(menu).toHaveCount(1);
		await expect(box).toHaveValue(first);
		await expect(menu).toHaveCount(0);
		await nextFrames(page);
		await expect(box).toBeFocused();
		// As when the window loses the focus and gets it back.
		await box.evaluate((element) => {
			element.blur();
			element.focus();
		});
		await page.keyboard.type(rest);
		current = `${first}${rest}`;
		await expect(box).toHaveValue(current);
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(
			sidebar(page).getByRole("link", { name: current, exact: true }),
		).toBeVisible();
	}
	expect((await getConversation(api, id)).title).toBe("Watering tulips");
});

test("deletes a conversation and restores it with Undo", async ({
	page,
	api,
}) => {
	await createConversation(api, { title: "Kept conversation" });
	const doomed = await createConversation(api, { title: "Doomed" });
	await page.goto(`/c/${doomed.id}`);
	const list = sidebar(page);
	await expect(list.getByRole("link", { name: "Doomed" })).toBeVisible();

	await list.getByRole("button", { name: "Actions for Doomed" }).click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(list.getByRole("link", { name: "Doomed" })).toHaveCount(0);
	await expect(
		list.getByRole("link", { name: "Kept conversation" }),
	).toBeVisible();

	await page.getByRole("button", { name: "Undo" }).click();
	await expect(list.getByRole("link", { name: "Doomed" })).toBeVisible();
	expect((await getConversation(api, doomed.id)).deletedAt).toBeNull();
});

test("regenerates a title from the conversation menu", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api);
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id, (c) => c.title !== null);
	await page.goto(`/c/${conversation.id}`);
	const list = sidebar(page);
	await expect(heading(page, "Fake title")).toBeVisible();

	llm.title("Better title");
	await list.getByRole("button", { name: "Actions for Fake title" }).click();
	await page.getByRole("menuitem", { name: "Regenerate title" }).click();
	await expect(heading(page, "Better title")).toBeVisible();
	await expect(list.getByRole("link", { name: "Better title" })).toBeVisible();
	await expect(list.getByRole("link", { name: "Fake title" })).toHaveCount(0);

	llm.titleError(400, "The title model refused");
	await list.getByRole("button", { name: "Actions for Better title" }).click();
	await page.getByRole("menuitem", { name: "Regenerate title" }).click();
	await expect(
		page.getByText('Could not regenerate the title of "Better title"'),
	).toBeVisible();
	await expect(heading(page, "Better title")).toBeVisible();
	expect(llm.requestsOf("title")).toHaveLength(3);
});

test("shows a regenerated title when its conversation is not open", async ({
	page,
	api,
	llm,
}) => {
	const titled = async (title: string) => {
		const conversation = await createConversation(api, { title });
		await sendMessage(api, conversation.id, null, "Question");
		return waitForConversation(api, conversation.id);
	};
	const first = await titled("First chat");
	await titled("Second chat");
	const list = sidebar(page);
	const link = (name: string) => list.getByRole("link", { name, exact: true });

	await test.step("started without opening it", async () => {
		await page.goto("/");
		const title = llm.titleStream();
		await chooseConversationAction(page, "First chat", "Regenerate title");
		await title.request;
		await title.send("Better first");
		await title.finish();
		await expect(link("New reply Better first")).toBeVisible();
		await expect(link("New reply First chat")).toHaveCount(0);
	});

	await test.step("left before it is done", async () => {
		await link("New reply Better first").click();
		await expect(heading(page, "Better first")).toBeVisible();
		const title = llm.titleStream();
		await chooseConversationAction(page, "Better first", "Regenerate title");
		await title.request;
		await link("New reply Second chat").click();
		await expect(heading(page, "Second chat")).toBeVisible();
		await title.send("Best first");
		await title.finish();
		await expect(link("Best first")).toBeVisible();
		await expect(heading(page, "Second chat")).toBeVisible();
		await link("Best first").click();
		await expect(heading(page, "Best first")).toBeVisible();
		await expect(page).toHaveURL(`/c/${first.id}`);
	});

	await test.step("listed among the generations", async () => {
		await page.getByRole("link", { name: "Generations" }).click();
		const rows = page.getByRole("row").filter({ hasText: "Best first" });
		await expect(
			rows.filter({ has: page.getByRole("cell", { name: /^title$/i }) }),
		).toHaveCount(2);
	});
});

test("loads more conversations when the sidebar is scrolled", async ({
	page,
	api,
}) => {
	// One more page than the list's page size of 50.
	const count = 55;
	for (let i = 1; i <= count; i++) {
		await createConversation(api, { title: `Conversation ${i}` });
	}
	await page.goto("/");
	const items = sidebar(page).getByRole("listitem");
	await expect(items).toHaveCount(50);
	await expect(
		sidebar(page).getByRole("link", { name: "Conversation 1", exact: true }),
	).toHaveCount(0);

	await sidebar(page).hover();
	await page.mouse.wheel(0, 10_000);
	await expect(items).toHaveCount(count);
	await expect(
		sidebar(page).getByRole("link", { name: "Conversation 1", exact: true }),
	).toBeVisible();
});

test("keeps the sidebar up to date when it is scrolled during a refetch", async ({
	page,
	api,
	llm,
}) => {
	// One more page than the list's page size of 50.
	for (let i = 1; i <= 55; i++) {
		await createConversation(api, { title: `Conversation ${i}` });
	}
	const other = await createConversation(api, { title: "Other chat" });
	const reply = llm.replyStream();
	await sendMessage(api, other.id, null, "Question");
	await page.goto("/");
	const link = (name: string) =>
		sidebar(page).getByRole("link", { name, exact: true });
	await expect(link("Generating Other chat")).toBeVisible();

	// Holds the refetch of the first page that the reply's end brings.
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let refetching = () => {};
	const refetchStarted = new Promise<void>((resolve) => {
		refetching = resolve;
	});
	await page.route(/\/api\/conversations\?/, async (route) => {
		const url = new URL(route.request().url());
		if (!url.searchParams.has("cursor")) {
			refetching();
			await held;
		}
		await route.continue();
	});
	await reply.send("Answer");
	await reply.finish();
	await refetchStarted;

	await sidebar(page).hover();
	await page.mouse.wheel(0, 10_000);
	// The next page waits for the refetch (or, as it must not, cancels it).
	await expect(
		sidebar(page)
			.getByRole("button", { name: "Loading…" })
			.or(link("Conversation 1")),
	).toBeAttached();
	release();
	await expect(link("New reply Other chat")).toBeVisible();
	await expect(link("Conversation 1")).toBeAttached();
});

test("cuts long titles in the sidebar at the right end of their rows", async ({
	page,
	api,
}) => {
	const long = (name: string) =>
		`${name} ${"about a very long subject that does not fit ".repeat(4)}`.trim();
	const other = await createConversation(api, { title: long("Other") });
	const open = await createConversation(api, { title: long("Open") });
	await page.goto(`/c/${open.id}`);

	// The open conversation is shown in bold.
	for (const conversation of [open, other]) {
		const title = conversation.title ?? "";
		const link = sidebar(page).getByRole("link", { name: title, exact: true });
		await expect(link).toHaveAttribute("title", title);
		const text = link.locator("span");
		// Cut on one line, not wrapped.
		expect(await text.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
			true,
		);
		const box = await text.boundingBox();
		const row = await link.boundingBox();
		if (box === null || row === null) throw new Error("Not laid out");
		// The padding is that of the left side.
		expect(box.x + box.width).toBe(row.x + row.width - 8);
	}
});

// Resolves once the end marker below the main thread's messages is (or is
// not) in view. The app's own observer of the marker was created before this
// one, so it has been notified by then too.
async function endInView(main: Locator, visible: boolean): Promise<void> {
	await main.evaluate(
		(section, visible) =>
			new Promise<void>((resolve, reject) => {
				const end = [...section.querySelectorAll("article")].at(-1)
					?.parentElement?.lastElementChild;
				if (end == null) {
					reject(new Error("No end marker"));
					return;
				}
				const observer = new IntersectionObserver((entries) => {
					if (entries.some((e) => e.isIntersecting) === visible) {
						observer.disconnect();
						resolve();
					}
				});
				observer.observe(end);
			}),
		visible,
	);
}

function lines(from: number, to: number): string {
	let text = "";
	for (let i = from; i <= to; i++) text += `Line ${i}\n\n`;
	return text;
}

test("follows a streaming reply only while its end is in view", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Write many lines");
	const main = mainThread(page);
	const line = (n: number) => main.getByText(`Line ${n}`, { exact: true });

	await reply.send(lines(1, 20));
	await expect(line(20)).toBeInViewport();
	await reply.send(lines(21, 40));
	await expect(line(40)).toBeInViewport();
	await expect(line(1)).not.toBeInViewport();

	await main.evaluate((section) => {
		section.scrollTop = 0;
	});
	await endInView(main, false);
	await reply.send(lines(41, 60));
	await expect(line(60)).toBeAttached();
	// The scroll happens in the same commit as the new text.
	expect(await main.evaluate((section) => section.scrollTop)).toBe(0);
	await expect(line(60)).not.toBeInViewport();
	await expect(line(1)).toBeInViewport();

	await main.evaluate((section) => {
		section.scrollTop = section.scrollHeight;
	});
	await endInView(main, true);
	await reply.send(lines(61, 80));
	await expect(line(80)).toBeInViewport();
	await reply.finish();
});

test("keeps the reply's last row above the composer while reading it", async ({
	page,
	api,
	llm,
}) => {
	llm.reply(lines(1, 80));
	const conversation = await createConversation(api, { title: "Long" });
	await sendMessage(api, conversation.id, null, "Write many lines");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page);
	await expect(reply.getByText("Line 80", { exact: true })).toBeAttached();

	// Halfway through the reply. The wheel ends keeping the reply's start in
	// place, which a script's scrolling does not.
	await wheel(page, mainThread(page), 100);
	await settledScrollTop(mainThread(page));
	await reply.getByText("Line 30", { exact: true }).evaluate((element) => {
		element.scrollIntoView({ block: "center" });
	});
	await expect(
		reply.getByText("Line 80", { exact: true }),
	).not.toBeInViewport();
	const model = reply.getByText(/^fake-model/);
	const copy = reply.getByRole("button", { name: "Copy", exact: true });
	await expect(model).toBeInViewport();
	await expect(copy).toBeInViewport();

	const bottom = async (locator: Locator) => {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not rendered");
		return box.y + box.height;
	};
	const top = async (locator: Locator) => {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not rendered");
		return box.y;
	};
	const form = composer(page);
	expect(await bottom(copy)).toBeLessThanOrEqual(await top(form));
	expect(await bottom(model)).toBeLessThanOrEqual(await top(form));

	// A taller composer moves the row up with it.
	const initialTop = await top(form);
	await messageBox(page).fill("one\ntwo\nthree\nfour\nfive\nsix\nseven");
	await expect.poll(() => top(form)).toBeLessThan(initialTop - 50);
	await expect
		.poll(async () => (await bottom(copy)) <= (await top(form)))
		.toBe(true);
	expect(await bottom(model)).toBeLessThanOrEqual(await top(form));
	await expect(copy).toBeInViewport();
});

// The refetch of the conversation shows the reply complete before its stream
// arrives, so the page drops the stream without its end event; the title
// saved meanwhile must still show up.
test("shows the title when the refetch beats the reply's stream", async ({
	page,
	api,
	llm,
}) => {
	// The reply is answered at once; the title is held.
	const title = llm.titleStream();
	let refetched = () => {};
	const conversationRefetched = new Promise<void>((resolve) => {
		refetched = resolve;
	});
	// The conversation page's first fetch is answered once the reply is done,
	// and the reply's stream only after that.
	await page.route(/\/api\/conversations\/[^/?]+$/, async (route) => {
		const request = route.request();
		if (request.method() !== "GET") return route.continue();
		const id = new URL(request.url()).pathname.split("/").at(-1) ?? "";
		await waitForConversation(api, id);
		const response = await route.fetch();
		await route.fulfill({ response });
		refetched();
	});
	await page.route(/\/api\/generations\/[^/]+\/events$/, async (route) => {
		await conversationRefetched;
		await route.continue().catch(() => {});
	});

	await page.goto("/");
	await send(page, "Quick question");
	await expect(assistantMessages(page).getByText("Fake reply")).toBeVisible();
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	await title.send("Quick title");
	await title.finish();
	const id = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	await waitForConversation(api, id, (c) => c.title === "Quick title");
	await expect(heading(page, "Quick title")).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "Quick title" }),
	).toBeVisible();
});

test.describe("on a narrow touch screen", () => {
	test.use({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
	});

	test("renames and deletes the conversation from its header", async ({
		page,
		api,
	}) => {
		const { id } = await createConversation(api, { title: "Roses" });
		await page.goto(`/c/${id}`);
		await expect(heading(page, "Roses")).toBeVisible();
		await conversationActions(page).tap();
		await page.getByRole("menuitem", { name: "Rename…" }).tap();
		const dialog = page.getByRole("dialog", { name: "Rename conversation" });
		const title = dialog.getByRole("textbox", { name: "Title" });
		await expect(title).toBeFocused();
		await title.fill("Pruning roses");
		await dialog.getByRole("button", { name: "Save" }).tap();
		await expect(dialog).toHaveCount(0);
		await expect(heading(page, "Pruning roses")).toBeVisible();
		expect((await getConversation(api, id)).title).toBe("Pruning roses");

		await conversationActions(page).tap();
		await page.getByRole("menuitem", { name: "Delete" }).tap();
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByText("Conversation deleted")).toBeVisible();
		expect((await getConversation(api, id)).deletedAt).not.toBeNull();

		await page.getByRole("button", { name: "Undo" }).tap();
		await expect
			.poll(async () => (await getConversation(api, id)).deletedAt)
			.toBeNull();
	});
});
