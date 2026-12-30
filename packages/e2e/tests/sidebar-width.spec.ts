import type { Page } from "@playwright/test";
import {
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames, selectedText } from "../src/selection.ts";
import {
	animationsFinished,
	asidePane,
	assistantMessages,
	mainThread,
	messageBox,
	sidebar,
	sidebarEdge,
} from "../src/ui.ts";

const LONG_TEXT =
	"Ferries_between_Dar_es_Salaam_and_Zanzibar_run_all_year_except_in_storms ".repeat(
		6,
	);

async function sidebarWidth(page: Page): Promise<number> {
	const box = await page.getByRole("complementary").first().boundingBox();
	if (box === null) throw new Error("The sidebar is not visible");
	return box.width;
}

// Presses the button on the sidebar's edge and moves the pointer to each of
// `xs`, leaving the button pressed.
async function dragEdge(page: Page, ...xs: number[]): Promise<void> {
	await page.mouse.move(await sidebarWidth(page), 450);
	await page.mouse.down();
	for (const x of xs) await page.mouse.move(x, 450, { steps: 8 });
	await nextFrames(page);
}

// Neither the window nor the containers the pages scroll in go on to the right.
async function expectNoOverflow(page: Page): Promise<void> {
	const overflows = await page
		.locator("html, main, main section, main aside")
		.evaluateAll((elements) =>
			elements.map((e) => e.scrollWidth - e.clientWidth),
		);
	expect(overflows.length).toBeGreaterThan(1);
	expect(Math.max(...overflows)).toBe(0);
}

test("dragging the sidebar's edge changes its width, also after a reload", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await createConversation(api, { title: "Ferries" });
	llm.reply(LONG_TEXT);
	await sendMessage(api, id, null, LONG_TEXT);
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	await expect(assistantMessages(page)).toBeVisible();
	await expect(messageBox(page)).toBeFocused();
	expect(await sidebarWidth(page)).toBe(256);

	// Over the text of the messages and of the sidebar.
	await dragEdge(page, 800, 100, 360);
	expect(await sidebarWidth(page)).toBe(360);
	expect(await selectedText(page)).toBe("");
	const cursorAt = (x: number) =>
		page.evaluate((x) => {
			const element = document.elementFromPoint(x, 450);
			return element && getComputedStyle(element).cursor;
		}, x);
	expect(await cursorAt(100)).toBe("col-resize");
	expect(await cursorAt(900)).toBe("col-resize");
	await page.mouse.up();
	expect(await cursorAt(900)).not.toBe("col-resize");
	await expect(messageBox(page)).toBeFocused();
	expect((await mainThread(page).boundingBox())?.x).toBe(360);

	// The drag is over.
	await page.mouse.move(600, 450);
	await nextFrames(page);
	expect(await sidebarWidth(page)).toBe(360);

	// In every state the page shows while it loads.
	await page.addInitScript(() => {
		const widths: number[] = [];
		Object.assign(window, { sidebarWidths: widths });
		const record = () => {
			const aside = document.querySelector("aside");
			if (aside) widths.push(aside.getBoundingClientRect().width);
			requestAnimationFrame(record);
		};
		requestAnimationFrame(record);
	});
	await page.reload();
	await expect(
		sidebar(page).getByRole("link", { name: "Ferries" }),
	).toBeVisible();
	const widths = await page.evaluate(() =>
		Reflect.get(window, "sidebarWidths"),
	);
	expect(new Set(widths)).toEqual(new Set([360]));
});

test("the sidebar's width stops at its limits, and a drag ends outside the window", async ({
	page,
}) => {
	await page.goto("/");
	await dragEdge(page, 40);
	expect(await sidebarWidth(page)).toBe(192);
	await page.mouse.move(-50, 450);
	await page.mouse.up();
	await page.mouse.move(300, 450);
	await nextFrames(page);
	expect(await sidebarWidth(page)).toBe(192);

	await dragEdge(page, 900);
	expect(await sidebarWidth(page)).toBe(480);
	await page.mouse.up();
});

test("a double click on the sidebar's edge brings the default width back", async ({
	page,
}) => {
	await page.goto("/");
	await dragEdge(page, 400);
	await page.mouse.up();
	expect(await sidebarWidth(page)).toBe(400);
	await sidebarEdge(page).dblclick();
	await expect.poll(() => sidebarWidth(page)).toBe(256);
	await page.reload();
	await expect(sidebarEdge(page)).toBeAttached();
	expect(await sidebarWidth(page)).toBe(256);
});

test("the sidebar's edge is held from its line outwards, clear of the list's scroll bar", async ({
	page,
	api,
}) => {
	await createConversation(api, { title: "Ferries" });
	await page.goto("/");
	const row = sidebar(page).getByRole("listitem");
	await expect(row).toBeVisible();
	const edge = await sidebarEdge(page).boundingBox();
	expect(edge).toEqual({ x: 255, y: 0, width: 8, height: 720 });
	const list = await sidebar(page).boundingBox();
	expect((list?.x ?? 0) + (list?.width ?? 0)).toBe(255);
	await expect(sidebarEdge(page)).toHaveCSS("cursor", "col-resize");
	const line = sidebarEdge(page).locator("> div").first();
	expect(await line.boundingBox()).toMatchObject({ x: 255, width: 2 });
	await expect(line).toHaveCSS("opacity", "0");
	await sidebarEdge(page).hover();
	await expect(line).toHaveCSS("opacity", "1");
});

test("a window less than twice as wide caps the sidebar but not the kept width", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await createConversation(api, { title: LONG_TEXT });
	llm.reply(`${LONG_TEXT}\n\n\`\`\`\n${LONG_TEXT}\n\`\`\``);
	await sendMessage(api, id, null, LONG_TEXT);
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	await expect(assistantMessages(page)).toBeVisible();
	await dragEdge(page, 700);
	await page.mouse.up();
	expect(await sidebarWidth(page)).toBe(480);

	await page.setViewportSize({ width: 768, height: 720 });
	await expect.poll(() => sidebarWidth(page)).toBe(384);
	await expectNoOverflow(page);
	// Pulling it further out changes nothing.
	await dragEdge(page, 600);
	expect(await sidebarWidth(page)).toBe(384);
	await page.mouse.up();
	for (const path of ["/", "/generations", "/settings/presets", "/trash"]) {
		await page.goto(path);
		await expect(sidebarEdge(page)).toBeAttached();
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await expectNoOverflow(page);
	}

	await page.setViewportSize({ width: 1280, height: 720 });
	await expect.poll(() => sidebarWidth(page)).toBe(480);

	await page.setViewportSize({ width: 768, height: 720 });
	await dragEdge(page, 350);
	await page.mouse.up();
	await page.setViewportSize({ width: 1280, height: 720 });
	await expect.poll(() => sidebarWidth(page)).toBe(350);
});

test("the widest sidebar keeps the thread and an aside within the window", async ({
	page,
	api,
	llm,
}) => {
	await page.setViewportSize({ width: 1024, height: 720 });
	const { id } = await createConversation(api, { title: "Ferries" });
	llm.reply(LONG_TEXT);
	const posted = await sendMessage(api, id, null, "Question");
	const reply = postedMessage(posted, "assistant");
	await waitForConversation(api, id);
	llm.reply(LONG_TEXT);
	const aside = await sendAside(api, id, reply.id, "Ferries", "Why?");
	await waitForConversation(api, id);
	await page.goto(`/c/${id}?aside=${postedMessage(aside, "user").id}`);
	await expect(asidePane(page)).toBeVisible();
	await dragEdge(page, 700);
	await page.mouse.up();
	expect(await sidebarWidth(page)).toBe(480);
	await expectNoOverflow(page);
});

test.describe("on a touch screen", () => {
	test.use({
		viewport: { width: 1180, height: 746 },
		hasTouch: true,
		isMobile: true,
	});

	test("the sidebar has the kept width, and nothing to drag", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("caw:sidebar-width", "320"),
		);
		await page.goto("/");
		await expect(messageBox(page)).toBeVisible();
		expect(await sidebarWidth(page)).toBe(320);
		await expect(sidebarEdge(page)).toHaveCount(0);
	});
});

test("the kept width does not change the sheet of a narrow screen", async ({
	page,
}) => {
	const widthInSheet = async () => {
		await page.getByRole("button", { name: "Open sidebar" }).click();
		const sheet = page.getByRole("dialog", { name: "Sidebar" });
		await expect(sheet).toBeVisible();
		await animationsFinished(sheet);
		await expect(sidebarEdge(page)).toHaveCount(0);
		return sidebarWidth(page);
	};
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	const before = await widthInSheet();
	await page.evaluate(() => localStorage.setItem("caw:sidebar-width", "200"));
	await page.reload();
	expect(await widthInSheet()).toBe(before);
});
