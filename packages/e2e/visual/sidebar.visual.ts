import type { Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	importConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { openReply, type SceneContext, scene } from "../src/scene.ts";
import {
	chooseConversationAction,
	conversationActions,
	mainThread,
	projectsSection,
	sidebar,
	sidebarEdge,
} from "../src/ui.ts";

const LONG_TITLE =
	"How do the ferries between Dar es Salaam and Zanzibar run in the rainy season?";
const LONG_PROJECT =
	"Field notes and source documents of the East African coast survey";

function isNarrow({ view }: SceneContext): boolean {
	return view.endsWith("narrow");
}

// The box of the sidebar with everything in it: beside the page, or in the
// sheet, which this opens on narrow screens.
async function showSidebar(context: SceneContext) {
	const { page } = context;
	if (!isNarrow(context)) return page.getByRole("complementary").first();
	await page.getByRole("button", { name: "Open sidebar" }).click();
	const sheet = page.getByRole("dialog", { name: "Sidebar" });
	await expect(sheet).toBeVisible();
	return sheet;
}

function searchBox(page: Page) {
	return page.getByRole("searchbox", { name: "Search conversations" });
}

scene(
	"list",
	{
		checks: [
			"Space alone, without a line, parts the projects from the conversations, and the conversations from the links at the bottom; the links' icons and labels are aligned.",
			"The search box has a magnifying glass at its left and, with text in it, a clear button at its right; neither covers the text.",
			"Each date heading is muted, closer to the conversations under it than to those above it.",
			"The spinner of a running reply and the blue and red dots of unseen replies are before the titles, told apart and aligned with each other.",
			"Long titles and project names reach the right end of the rows, or the project label there, and are cut off with an ellipsis; no menu button shows.",
			"The labels of conversations in a project are set off from the titles by their background.",
			"The open conversation and its project are highlighted; the Projects heading is not.",
			"The plus of the Projects heading is at its right end, level with its text, and the heading's arrow is in line with the icons of the projects below.",
			"In the images `start`, `middle` and `end`, the conversations and the projects fade smoothly into the sidebar's background at the top and bottom of their lists where they go on.",
			"In `middle`, a date heading is whole at the top of the conversations, with no text showing through it, and the rows fade out right below it.",
			"In `start` the first date heading, and in `end` the last conversation, are not faded.",
		],
	},
	async (context) => {
		const { api, llm, page, shot } = context;
		const project = await createProject(api, LONG_PROJECT);
		await createProject(api, "Garden");
		await importConversation(api, {
			title: "An old conversation from spring",
			at: new Date(2024, 4, 10, 12).getTime(),
			messages: [{ key: "question", role: "user", content: "Question" }],
		});
		await importConversation(api, {
			title: "Another one of that day, in a project",
			at: new Date(2024, 4, 10, 11).getTime(),
			projectId: project.id,
			messages: [{ key: "question", role: "user", content: "Question" }],
		});

		const failed = await createConversation(api, {
			title: `Failed: ${LONG_TITLE}`,
		});
		llm.replyError(400, "Refused");
		await sendMessage(api, failed.id, null, "Question");
		await waitForConversation(api, failed.id);
		const done = await createConversation(api, {
			title: LONG_TITLE,
			projectId: project.id,
		});
		await sendMessage(api, done.id, null, "Question");
		await waitForConversation(api, done.id);
		await createConversation(api, { title: "Short title" });
		const open = await createConversation(api, {
			title: "The open conversation",
			projectId: project.id,
		});
		const running = await createConversation(api, {
			title: `Running: ${LONG_TITLE}`,
		});
		const reply = llm.replyStream();
		await sendMessage(api, running.id, null, "Question");
		await reply.send("Once upon a time");

		await page.goto(`/c/${open.id}`);
		const box = await showSidebar(context);
		await searchBox(page).fill("ferries in the rainy season from Zanzibar");
		await expect(
			sidebar(page).getByRole("link", { name: /^Generating Running/ }),
		).toBeVisible();
		await expect(
			sidebar(page).getByRole("link", { name: /^New reply/ }),
		).toBeVisible();
		await expect(
			sidebar(page).getByRole("link", { name: /^Reply failed/ }),
		).toBeVisible();
		await expect(
			projectsSection(page).getByRole("link", { name: LONG_PROJECT }),
		).toHaveAttribute("aria-current", "location");
		// Chromium shows the clear button while the box is focused or hovered.
		await searchBox(page).hover();
		const area = isNarrow(context) ? {} : { around: [box], margin: 0 };
		await shot("", area);
		await reply.finish();

		for (let i = 1; i <= 20; i++) {
			await importConversation(api, {
				title: `${i}: ${LONG_TITLE}`,
				at: new Date(2023, 4, i, 12).getTime(),
				messages: [{ key: "question", role: "user", content: "Question" }],
			});
		}
		for (let i = 1; i <= 8; i++) await createProject(api, `Project ${i}`);
		const list = sidebar(page);
		await expect(list.getByRole("listitem")).toHaveCount(27);
		const projects = projectsSection(page).locator("section");
		await expect(projects.getByRole("listitem")).toHaveCount(10);
		await shot("start", area);
		// Leaves rows cut through at both ends.
		await list.evaluate((e) => e.scrollTo(0, 150));
		await projects.evaluate((e) => e.scrollTo(0, 50));
		await shot("middle", area);
		await list.evaluate((e) => e.scrollTo(0, e.scrollHeight));
		await shot("end", area);
	},
);

scene(
	"width",
	{
		checks: [
			"In the images `narrowest` and `widest`, the sidebar's parts (button, search box, projects, conversations, links) all reach from its left padding to the same, equal padding at its right.",
			"In `narrowest`, the search box's placeholder, the headings and the links at the bottom are whole; long titles and names are cut off with an ellipsis within their rows.",
			"In `widest`, the long titles show more of their text than in `narrowest`, and the page beside the sidebar is laid out in the rest of the window: its heading, messages and composer are whole and not covered.",
			"In both, a thin line parts the sidebar from the page, without a mark on it.",
			"In the images `hover` and `dragging`, the line between the sidebar and the page stands out from top to bottom by its color, and nothing else has changed: no text is selected or covered.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async (context) => {
		const { api, page, shot } = context;
		const project = await createProject(api, LONG_PROJECT);
		await createProject(api, "Garden");
		await createConversation(api, { title: LONG_TITLE });
		await createConversation(api, { title: "Short title" });
		await createConversation(api, {
			title: `Labelled: ${LONG_TITLE}`,
			projectId: project.id,
		});
		await openReply(context, `${LONG_TITLE} `.repeat(8), { title: LONG_TITLE });
		await expect(sidebar(page).getByRole("listitem")).toHaveCount(4);
		const edge = sidebarEdge(page);
		const dragTo = async (x: number) => {
			await edge.hover();
			await page.mouse.down();
			await page.mouse.move(x, 450, { steps: 4 });
		};
		await dragTo(100);
		await page.mouse.up();
		await page.mouse.move(700, 450);
		await expect(edge.locator("> div").first()).toHaveCSS("opacity", "0");
		await shot("narrowest");
		await edge.hover();
		await shot("hover", { around: [edge], margin: 200 });
		await dragTo(900);
		await shot("dragging");
		await page.mouse.up();
		await page.mouse.move(700, 450);
		await expect(edge.locator("> div").first()).toHaveCSS("opacity", "0");
		await shot("widest");
	},
);

scene(
	"projects-heading",
	{
		checks: [
			"The Projects heading has a background while the pointer is on it, reaching from the left end of the rows below to the plus; its text is readable on it at the left, and its arrow points down while the list is open.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async ({ api, page, shot }) => {
		await createProject(api, "Garden");
		await page.goto("/");
		const section = projectsSection(page);
		await expect(section.getByRole("link", { name: "Garden" })).toBeVisible();
		await section.getByRole("button", { name: "Projects" }).hover();
		await shot("", { around: [section], zoom: true });
	},
);

scene(
	"project-menu",
	{
		checks: [
			"In the image `closed` no row has a menu button (three dots); in the image `open` only the Garden project has one, at its right end, with a background of its own on that of the row.",
			"The long name of the open project reaches the right end of its row, cut off with an ellipsis, and the row's background reaches a little further.",
			"The menu of the Garden project lists Rename… and, in red, Delete…, whole and readable, and does not cover the project's name; it opens from the left edge of its button to the right.",
		],
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async (context) => {
		const { api, page, shot } = context;
		await createConversation(api, { title: LONG_TITLE });
		await createConversation(api, { title: "Short title" });
		const { id } = await createProject(api, LONG_PROJECT);
		await createProject(api, "Garden");
		await page.goto(`/p/${id}`);
		const box = await showSidebar(context);
		const area = isNarrow(context) ? {} : { around: [box], margin: 0 };
		await expect(
			sidebar(page).getByRole("link", { name: "Short title" }),
		).toBeVisible();
		await expect(
			projectsSection(page).getByRole("link", { name: LONG_PROJECT }),
		).toHaveAttribute("aria-current", "page");
		await shot("closed", area);
		await projectsSection(page)
			.getByRole("button", { name: "Actions for Garden" })
			.click();
		const menu = page.getByRole("menu");
		await expect(menu).toBeVisible();
		// Reaches the sidebar's edge and the conversations below.
		await shot("open", { around: [menu], margin: 260 });
	},
);

scene(
	"row-hover",
	{
		checks: [
			"In the image `idle` no row has a menu button (three dots), and each long name, or the project label after it, reaches the right end of its row, cut off with an ellipsis.",
			"In the other images only the row under the pointer (in `focus`, the one with the focus) has a menu button, at its right end and in the middle of its height.",
			"The row with the button has a background from end to end, also in the images `-button`, where the pointer is on the button.",
			"No text shows under or between the three dots: long text fades smoothly into the row's background before them, starting at the same place as in the image `idle`.",
			"The background is even: no edge or change of color shows where the text fades or around the button, on the open conversation's row too.",
			"The short title is whole beside the button.",
			"In the images `-button`, the button under the pointer has no background of its own: the row looks as in the image without `-button`.",
			"In the image `focus`, the button has a ring that is whole, not cut off at the row's edges.",
		],
	},
	async (context) => {
		const { api, page, shot } = context;
		const { id: projectId } = await createProject(api, LONG_PROJECT);
		await createProject(api, "Garden");
		const open = await createConversation(api, {
			title: `Open: ${LONG_TITLE}`,
		});
		await createConversation(api, { title: "Short title" });
		await createConversation(api, { title: LONG_TITLE });
		await createConversation(api, {
			title: `Labelled: ${LONG_TITLE}`,
			projectId,
		});
		await page.goto(`/c/${open.id}`);
		await showSidebar(context);
		const projects = projectsSection(page);
		const conversations = sidebar(page);
		const rows = [
			{ kind: "project", list: projects, name: LONG_PROJECT },
			{
				kind: "labelled",
				list: conversations,
				name: `Labelled: ${LONG_TITLE}`,
			},
			{ kind: "long", list: conversations, name: LONG_TITLE },
			{ kind: "short", list: conversations, name: "Short title" },
			{ kind: "open", list: conversations, name: `Open: ${LONG_TITLE}` },
		];
		const area = {
			around: [projects, conversations].map((list) => list.getByRole("list")),
			zoom: true,
		};
		await expect(conversations.getByRole("listitem")).toHaveCount(4);
		await expect(projects.getByRole("listitem")).toHaveCount(2);
		await searchBox(page).hover();
		await shot("idle", area);
		for (const { kind, list, name } of rows) {
			const row = list
				.getByRole("listitem")
				.filter({ has: page.getByTitle(name, { exact: true }) });
			const button = row.getByRole("button");
			await row.getByRole("link").hover();
			await expect(button).toHaveCSS("opacity", "1");
			await shot(kind, area);
			if (kind === "short" || kind === "long") continue;
			await button.hover();
			await shot(`${kind}-button`, area);
		}
		await searchBox(page).hover();
		await projects.getByRole("link", { name: LONG_PROJECT }).focus();
		await page.keyboard.press("Tab");
		await expect(
			projects.getByRole("button", { name: `Actions for ${LONG_PROJECT}` }),
		).toBeFocused();
		await shot("focus", area);
	},
);

scene(
	"conversation-menu",
	{
		checks: [
			"The menu of the conversation lists its five items, each on one line, whole and readable; the last one, Delete, is in red, the others are not.",
			"The menu is under its button, the only one shown, on a row with a background, within the screen; on the wide screen it reaches over the page and leaves the titles of the conversations readable.",
		],
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async (context) => {
		const { api, page, shot } = context;
		const { id: projectId } = await createProject(api, "Garden");
		for (const title of ["Tides", "Short title", "Harbours"]) {
			await createConversation(api, { title });
		}
		await createConversation(api, { title: LONG_TITLE, projectId });
		await page.goto("/");
		await showSidebar(context);
		await sidebar(page)
			.getByRole("button", { name: `Actions for ${LONG_TITLE}` })
			.click();
		const menu = page.getByRole("menu");
		await expect(menu).toBeVisible();
		await shot("", { around: [menu], margin: 260 });
	},
);

scene(
	"settings-links",
	{
		checks: [
			"The links between the settings pages are in a row over a line, with their icons and labels aligned, and the current page's is highlighted.",
			"On the wide screen the list of presets fills the page below them without touching its edges.",
		],
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/settings/presets");
		await expect(
			page.getByRole("list", { name: "Presets" }).getByRole("listitem"),
		).toHaveCount(1);
		await shot();
	},
);

scene(
	"conversation-header",
	{
		checks: [
			"The project's name, after a folder icon, is before the conversation's title, muted, smaller and parted from it by an arrow.",
			"Both are cut off with an ellipsis, enough of each being left to recognize it.",
			"The three buttons at the right are whole, on the same line.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const project = await createProject(api, LONG_PROJECT);
		const { id } = await createConversation(api, {
			title: LONG_TITLE,
			projectId: project.id,
		});
		await page.goto(`/c/${id}`);
		await expect(
			mainThread(page).getByRole("link", { name: LONG_PROJECT }),
		).toBeVisible();
		await shot("", {
			around: [
				mainThread(page).getByRole("heading", { level: 1 }),
				mainThread(page).getByRole("link", { name: LONG_PROJECT }),
				conversationActions(page),
			],
			margin: 16,
		});
	},
);

scene(
	"rename-dialog",
	{
		checks: [
			"The field's text is selected and readable.",
			"The dialog's title, text, field and buttons are within it, and the long title of the conversation does not make it wider.",
			"After saving with the field empty, Required is in red under the field, whose border is red, between it and the buttons.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { api, page, shot } = context;
		await createConversation(api, { title: LONG_TITLE });
		await page.goto("/");
		await showSidebar(context);
		await chooseConversationAction(page, LONG_TITLE, "Rename…");
		const dialog = page.getByRole("dialog", { name: "Rename conversation" });
		await expect(dialog.getByRole("textbox")).toHaveValue(LONG_TITLE);
		await shot();
		await dialog.getByRole("textbox").fill("");
		await dialog.getByRole("button", { name: "Save" }).click();
		await expect(dialog.getByText("Required")).toBeVisible();
		await shot("required", { around: [dialog] });
	},
);

scene(
	"move-dialog",
	{
		checks: [
			"The list of projects is cut at its bottom edge within the dialog, showing that there are more, and the project under the pointer is highlighted.",
			"The conversation's long title and the long project names are cut off with an ellipsis within the dialog, clear of its close button.",
			"The folder icons and the names are aligned.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { api, page, shot } = context;
		for (let i = 1; i <= 30; i++) {
			await createProject(api, i % 4 === 0 ? `${LONG_PROJECT} ${i}` : `P${i}`);
		}
		await createConversation(api, { title: LONG_TITLE });
		await page.goto("/");
		await showSidebar(context);
		await chooseConversationAction(page, LONG_TITLE, "Move to project…");
		const dialog = page.getByRole("dialog", { name: "Move to project" });
		await dialog.getByRole("option").nth(4).hover();
		await shot("top", { around: [dialog] });
		await dialog.getByRole("option").last().scrollIntoViewIfNeeded();
		await dialog.getByRole("option").nth(27).hover();
		await shot("scrolled", { around: [dialog] });
	},
);

scene(
	"move-dialog-error",
	{
		checks: [
			"The error is in red between the conversation's title and the search field, aligned with the title and clear of both.",
			"The projects can still be chosen: their names are not faded.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { api, page, shot } = context;
		await createProject(api, "Garden");
		await createProject(api, "Kitchen");
		const { id } = await createConversation(api, { title: "Loose chat" });
		await page.goto("/");
		await showSidebar(context);
		await chooseConversationAction(page, "Loose chat", "Move to project…");
		const dialog = page.getByRole("dialog", { name: "Move to project" });
		await api.api.conversations[":id"].$delete({ param: { id } });
		await api.api.conversations[":id"].purge.$post({ param: { id } });
		await dialog.getByRole("option", { name: "Garden" }).click();
		await expect(dialog.getByRole("alert")).toBeVisible();
		await shot("", { around: [dialog] });
	},
);

scene(
	"failure-toast",
	{
		checks: [
			"The toast tells first what could not be done and with what, and the error on a line below, set in a lighter weight; both are readable on its background.",
			"In the image `long`, the conversation's title is given whole, wrapped within the toast, and the toast is within the screen.",
			"The icon is before the text, not squeezed, with space between them.",
			"In the image `long`, the dialog opened meanwhile is still there, without an error in it.",
			"The close button (a cross) is at the toast's right end, level with the first line, within the toast and clear of the text.",
			"In the image `stacked`, the newest toast is in front, its text and close button readable, with the edges of the older ones behind it and no text of theirs showing through.",
			"In the image `expanded`, the three toasts are one above the other without overlapping, each with its own close button clear of its text.",
			"In the image `hovered`, the close button under the pointer has a background of its own, and the cross stays readable.",
		],
	},
	async (context) => {
		const { api, page, shot } = context;
		await createProject(api, "Garden");
		await createConversation(api, { title: LONG_TITLE });
		await createConversation(api, { title: "Ferries" });
		let release: (() => void) | undefined;
		await page.route("**/api/conversations/*", async (route) => {
			if (route.request().method() !== "PATCH") return route.continue();
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			await route.fulfill({
				status: 500,
				json: { error: { code: "internal", message: "The disk is full" } },
			});
		});
		await page.goto("/");
		await showSidebar(context);
		const toast = page.locator("[data-sonner-toast]");

		// Chooses a project and closes the dialog before the response, which the
		// function returned lets arrive.
		const moveAndClose = async (title: string) => {
			release = undefined;
			await chooseConversationAction(page, title, "Move to project…");
			const dialog = page.getByRole("dialog", { name: "Move to project" });
			await dialog.getByRole("option", { name: "Garden" }).click();
			await expect.poll(() => release !== undefined).toBe(true);
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			return () => release?.();
		};

		const failShort = await moveAndClose("Ferries");
		failShort();
		await expect(toast).toBeVisible();
		await shot("short", { around: [toast], zoom: true });
		await toast.getByRole("button", { name: "Close" }).click();
		await expect(toast).toHaveCount(0);

		const failLong = await moveAndClose(LONG_TITLE);
		await chooseConversationAction(page, "Ferries", "Rename…");
		await expect(
			page.getByRole("dialog", { name: "Rename conversation" }),
		).toBeVisible();
		failLong();
		await expect(toast).toBeVisible();
		await shot("long");
		await page.keyboard.press("Escape");

		for (const [index, title] of ["Ferries", "Ferries"].entries()) {
			const fail = await moveAndClose(title);
			fail();
			await expect(toast).toHaveCount(index + 2);
		}
		await page.mouse.move(1, 1);
		await shot("stacked", { around: [toast.first()], margin: 48, zoom: true });
		await toast.first().hover();
		await expect(toast.last()).toHaveAttribute("data-expanded", "true");
		await shot("expanded");
		const close = toast.first().getByRole("button", { name: "Close" });
		await close.hover();
		await shot("hovered", { around: [close], margin: 32, zoom: true });
	},
);
