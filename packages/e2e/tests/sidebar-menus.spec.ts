import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import { animationsFinished, projectsSection, sidebar } from "../src/ui.ts";

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("Not visible");
	return box;
}

// Opens the menu of `name` in `list` and gives it with the boxes to compare.
async function openMenu(page: Page, list: Locator, name: string) {
	const button = list.getByRole("button", { name: `Actions for ${name}` });
	// Hidden from the roles while the menu is open.
	await expect(button).toBeVisible();
	const buttonBox = await boxOf(button);
	await button.click();
	const menu = page.getByRole("menu");
	await expect(menu).toBeVisible();
	await animationsFinished(menu);
	return { menu, box: await boxOf(menu), buttonBox };
}

test("each item of a conversation's menu is on one line", async ({
	page,
	api,
}) => {
	const { id: projectId } = await createProject(api, "Garden");
	await createConversation(api, { title: "Roses", projectId });
	await page.goto("/");
	const { menu } = await openMenu(page, sidebar(page), "Roses");
	const items = menu.getByRole("menuitem");
	await expect(items).toHaveText([
		"Rename…",
		"Regenerate title",
		"Move to project…",
		"Remove from project",
		"Delete",
	]);
	const heights = await items.evaluateAll((elements) =>
		elements.map((element) => element.getBoundingClientRect().height),
	);
	expect(new Set(heights).size).toBe(1);
});

for (const { kind, list } of [
	{ kind: "conversation", list: sidebar },
	{ kind: "project", list: projectsSection },
]) {
	test(`the menu of a ${kind} opens from its button past the sidebar's edge`, async ({
		page,
		api,
	}) => {
		const { id: projectId } = await createProject(api, "Garden");
		await createConversation(api, { title: "Garden", projectId });
		await page.goto("/");
		const aside = await boxOf(page.getByRole("complementary").first());
		const { box, buttonBox } = await openMenu(page, list(page), "Garden");
		expect(Math.abs(box.x - buttonBox.x)).toBeLessThan(1);
		expect(box.x + box.width).toBeGreaterThan(aside.x + aside.width);
	});

	for (const width of [390, 320]) {
		test(`the menu of a ${kind} is within a screen ${width}px wide`, async ({
			page,
			api,
		}) => {
			await page.setViewportSize({ width, height: 844 });
			const { id: projectId } = await createProject(api, "Garden");
			await createConversation(api, { title: "Garden", projectId });
			await page.goto("/");
			await page.getByRole("button", { name: "Open sidebar" }).click();
			await animationsFinished(page.getByRole("dialog", { name: "Sidebar" }));
			const { box } = await openMenu(page, list(page), "Garden");
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(width);
		});
	}
}

// The color of highlighted rows, as computed styles give it.
async function rowHighlight(locator: Locator): Promise<string> {
	return locator.evaluate((element) => {
		const probe = document.createElement("div");
		probe.style.backgroundColor = "var(--sidebar-accent)";
		element.ownerDocument.body.append(probe);
		const color = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return color;
	});
}

const LONG_NAME =
	"Field notes and source documents of the East African coast survey";

for (const { kind, section, list } of [
	{ kind: "conversation", section: "Conversations", list: sidebar },
	{ kind: "project", section: "Projects", list: projectsSection },
]) {
	test.describe(`the menu button of a ${kind}`, () => {
		test.beforeEach(async ({ page, api }) => {
			for (const name of ["Garden", LONG_NAME]) {
				const { id: projectId } = await createProject(api, name);
				await createConversation(api, { title: name, projectId });
			}
			await page.goto("/");
			await expect(list(page).getByRole("listitem")).toHaveCount(2);
		});

		// By selectors, as an open menu hides the rest of the page from the roles.
		function row(page: Page, name: string) {
			const item = page
				.locator(`section[aria-label="${section}"] li`)
				.filter({ has: page.getByTitle(name, { exact: true }) });
			const link = item.locator("a");
			return {
				item,
				link,
				text: link.locator("> span").first(),
				// The label of a conversation's project, or else the text.
				end: link.locator("> span").last(),
				button: item.locator("button"),
				// What hides the text under the button.
				cover: item.locator("> span"),
			};
		}

		// The button shows only with its cover and the background of its row.
		async function expectButton(
			{ item, button, cover }: ReturnType<typeof row>,
			{ shown }: { shown: boolean },
		) {
			await expect(button).toHaveCSS("opacity", shown ? "1" : "0");
			await expect(cover).toHaveCSS("opacity", shown ? "1" : "0");
			await expect(item).toHaveCSS(
				"background-color",
				shown ? await rowHighlight(item) : "rgba(0, 0, 0, 0)",
			);
		}

		test("shows while the pointer is on the row, without moving anything", async ({
			page,
		}) => {
			const long = row(page, LONG_NAME);
			const { item, link, text, end, button, cover } = long;
			const other = row(page, "Garden");
			await page.mouse.move(640, 5);
			await expectButton(long, { shown: false });
			const boxes = async () => ({
				row: await boxOf(item),
				link: await boxOf(link),
				text: await boxOf(text),
				end: await boxOf(end),
			});
			const before = await boxes();
			const buttonBox = await boxOf(button);
			expect(before.row.height).toBe(32);
			expect(buttonBox).toMatchObject({ width: 32, height: 32 });
			expect(buttonBox.y).toBe(before.row.y);
			// Up to the padding, which is that of the left side.
			expect(before.link).toEqual(before.row);
			expect(await end.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
				true,
			);
			expect(before.end.x + before.end.width).toBe(
				before.row.x + before.row.width - 8,
			);
			expect(await boxOf(cover)).toEqual({
				x: buttonBox.x - 16,
				y: before.row.y,
				width: 48,
				height: 32,
			});

			await text.hover();
			await expectButton(long, { shown: true });
			await expectButton(other, { shown: false });
			expect(await boxes()).toEqual(before);

			// The very corner of the row still belongs to the button.
			await page.mouse.move(
				buttonBox.x + buttonBox.width - 4,
				buttonBox.y + buttonBox.height - 4,
			);
			await expectButton(long, { shown: true });
			expect(await boxes()).toEqual(before);
			// Only the row is highlighted, until the menu is open.
			await animationsFinished(button);
			await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
			await page.mouse.down();
			await page.mouse.up();
			await expect(page.getByRole("menu")).toBeVisible();
			await expect(button).not.toHaveCSS(
				"background-color",
				"rgba(0, 0, 0, 0)",
			);
			await expect(page).toHaveURL(/\/$/);
		});

		test("leaves the text fading out beside it to the link", async ({
			page,
		}) => {
			const long = row(page, LONG_NAME);
			const buttonBox = await boxOf(long.button);
			await page.mouse.move(buttonBox.x - 2, buttonBox.y + 16);
			await expectButton(long, { shown: true });
			await page.mouse.down();
			await page.mouse.up();
			await expect(page).toHaveURL(/\/[cp]\/[^/]+$/);
			await expect(page.getByRole("menu")).toHaveCount(0);
		});

		test("shows while it has the keyboard's focus", async ({ page }) => {
			const garden = row(page, "Garden");
			const { link, button } = garden;
			await page.mouse.move(640, 5);
			await link.focus();
			await expectButton(garden, { shown: false });
			await page.keyboard.press("Tab");
			await expect(button).toBeFocused();
			await expectButton(garden, { shown: true });

			await page.keyboard.press("Enter");
			await expect(page.getByRole("menu")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("menu")).toHaveCount(0);
			await expect(button).toBeFocused();
			await expectButton(garden, { shown: true });

			await page.keyboard.press("Tab");
			await expect(button).not.toBeFocused();
			await expectButton(garden, { shown: false });
		});

		test("shows while its menu is open, and not once a press has closed it", async ({
			page,
		}) => {
			const garden = row(page, "Garden");
			const { button } = garden;
			await button.click();
			const menu = page.getByRole("menu");
			await expect(menu).toBeVisible();
			await animationsFinished(menu);
			await page.mouse.move(640, 5);
			await expect(button).not.toBeFocused();
			await nextFrames(page);
			await animationsFinished(button);
			await expectButton(garden, { shown: true });

			await page.mouse.click(640, 5);
			await expect(menu).toHaveCount(0);
			await expect(button).toBeFocused();
			await expectButton(garden, { shown: false });
		});
	});
}

test("a long title without a project's label reaches the row's right end", async ({
	page,
	api,
}) => {
	await createConversation(api, { title: LONG_NAME });
	await page.goto("/");
	const link = sidebar(page).getByRole("link", { name: LONG_NAME });
	const title = link.locator("span");
	const before = await boxOf(title);
	const linkBox = await boxOf(link);
	expect(before.x + before.width).toBe(linkBox.x + linkBox.width - 8);
	await link.hover();
	await expect(sidebar(page).locator("li button")).toHaveCSS("opacity", "1");
	expect(await boxOf(title)).toEqual(before);
});

test("the Projects heading fills the row beside New project", async ({
	page,
	api,
}) => {
	await createProject(api, "Garden");
	await page.goto("/");
	const section = projectsSection(page);
	await expect(section.getByRole("listitem")).toHaveCount(1);
	const row = await boxOf(section);
	const heading = await boxOf(
		section.getByRole("button", { name: "Projects", exact: true }),
	);
	const create = await boxOf(
		section.getByRole("button", { name: "New project" }),
	);
	expect(heading).toMatchObject({ x: row.x, height: 32 });
	expect(create).toMatchObject({ y: heading.y, width: 32, height: 32 });
	expect(heading.x + heading.width).toBe(create.x);
	expect(create.x + create.width).toBe(row.x + row.width);

	// Its far end folds the list too.
	await page.mouse.click(create.x - 4, create.y + 28);
	await expect(section.getByRole("listitem")).toHaveCount(0);
});

for (const width of [1280, 390]) {
	test(`space parts the sidebar's lists on a screen ${width}px wide`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width, height: 700 });
		await createProject(api, "Garden");
		for (let i = 1; i <= 25; i++) {
			await createConversation(api, { title: `Conversation ${i}` });
		}
		await page.goto("/");
		if (width === 390) {
			await page.getByRole("button", { name: "Open sidebar" }).click();
			await animationsFinished(page.getByRole("dialog", { name: "Sidebar" }));
		}
		const conversations = sidebar(page);
		await expect(conversations.getByRole("link")).toHaveCount(25);

		const boxes = () =>
			Promise.all(
				[
					page.getByRole("search"),
					projectsSection(page),
					conversations,
					page.getByRole("navigation", { name: "Pages" }),
				].map(boxOf),
			);
		const before = await boxes();
		const gaps = before
			.slice(1)
			.map((box, i) => box.y - (before[i]?.y ?? 0) - (before[i]?.height ?? 0));
		expect(gaps).toEqual([8, 8, 8]);

		// Only the conversations scroll.
		await conversations.getByRole("link").last().scrollIntoViewIfNeeded();
		expect(await conversations.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
		expect(await boxes()).toEqual(before);
	});
}

for (const width of [1280, 390]) {
	test(`the conversations fade out where the list goes on, on a screen ${width}px wide`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width, height: 700 });
		for (let i = 1; i <= 3; i++) {
			await createConversation(api, { title: `Conversation ${i}` });
		}
		await page.goto("/");
		if (width === 390) {
			await page.getByRole("button", { name: "Open sidebar" }).click();
			await animationsFinished(page.getByRole("dialog", { name: "Sidebar" }));
		}
		const list = sidebar(page);
		const fades = list.locator("xpath=..").locator("[data-fade]");
		const expectFades = async (above: boolean, below: boolean) => {
			await expect(fades.nth(0)).toHaveCSS("opacity", above ? "1" : "0");
			await expect(fades.nth(1)).toHaveCSS("opacity", below ? "1" : "0");
		};
		await expect(fades).toHaveCount(2);
		await expect(list.getByRole("link")).toHaveCount(3);
		await nextFrames(page);
		await expectFades(false, false);

		// The list grows out of its box, without being scrolled.
		for (let i = 4; i <= 25; i++) {
			await createConversation(api, { title: `Conversation ${i}` });
		}
		await expect(list.getByRole("link")).toHaveCount(25);
		await expectFades(false, true);

		const box = await boxOf(list);
		const [top, bottom] = [
			await boxOf(fades.nth(0)),
			await boxOf(fades.nth(1)),
		];
		const heading = await boxOf(list.getByRole("heading"));
		expect(heading.y).toBe(box.y);
		expect(top).toMatchObject({
			x: box.x,
			y: heading.y + heading.height,
			width: heading.width,
		});
		expect(bottom).toMatchObject({ x: box.x, width: heading.width });

		// The list, and so its scroll bar, reaches the sidebar's edge; the rows
		// end where the search box does.
		const edge = await page
			.getByRole("complementary")
			.first()
			.evaluate(
				(e) =>
					e.getBoundingClientRect().right -
					Number.parseFloat(getComputedStyle(e).borderRightWidth),
			);
		const search = await boxOf(page.getByRole("search"));
		expect(box.x + box.width).toBeCloseTo(edge, 1);
		expect(heading.width).toBeCloseTo(search.width, 1);
		expect(bottom.y + bottom.height).toBe(box.y + box.height);

		await list.evaluate((e) => e.scrollTo(0, 200));
		await expectFades(true, true);

		await list.evaluate((e) => e.scrollTo(0, e.scrollHeight));
		await expectFades(true, false);

		await list.evaluate((e) => e.scrollTo(0, 0));
		await expectFades(false, true);

		// A row the focus moves to is not left in a fade.
		const rows = list.getByRole("link");
		const hidden = await rows.evaluateAll(
			(links, limit) =>
				links.findIndex((link) => link.getBoundingClientRect().top > limit),
			box.y + box.height,
		);
		expect(hidden).toBeGreaterThan(0);
		await rows.nth(hidden).focus();
		const row = await boxOf(rows.nth(hidden));
		expect(row.y).toBeGreaterThanOrEqual(top.y + top.height);
		expect(row.y + row.height).toBeLessThanOrEqual(bottom.y);
	});
}

test("the projects fade out where the list goes on", async ({ page, api }) => {
	await createProject(api, "Project 1");
	await page.goto("/");
	const section = projectsSection(page);
	const fades = section.locator("[data-fade]");
	const expectFades = async (above: boolean, below: boolean) => {
		await expect(fades.nth(0)).toHaveCSS("opacity", above ? "1" : "0");
		await expect(fades.nth(1)).toHaveCSS("opacity", below ? "1" : "0");
	};
	await expect(section.getByRole("link")).toHaveCount(1);
	await nextFrames(page);
	await expectFades(false, false);

	for (let i = 2; i <= 10; i++) await createProject(api, `Project ${i}`);
	await expect(section.getByRole("link")).toHaveCount(10);
	await expectFades(false, true);
	const scroller = section.locator("section");
	const box = await boxOf(scroller);
	expect(box.height).toBe(192);
	const [top, bottom] = [await boxOf(fades.nth(0)), await boxOf(fades.nth(1))];
	const search = await boxOf(page.getByRole("search"));
	expect(box.width).toBe(search.width + 12);
	expect(top).toMatchObject({ y: box.y, width: search.width });
	expect(bottom.width).toBe(search.width);
	expect(bottom.y + bottom.height).toBe(box.y + box.height);

	await scroller.evaluate((e) => e.scrollTo(0, 50));
	await expectFades(true, true);
	await scroller.evaluate((e) => e.scrollTo(0, e.scrollHeight));
	await expectFades(true, false);
});

test("the date of the conversations in view stays at the top of their list", async ({
	page,
	api,
}) => {
	await page.setViewportSize({ width: 1280, height: 700 });
	for (const year of [2024, 2023]) {
		for (let i = 1; i <= 20; i++) {
			await importConversation(api, {
				title: `${year}: ${i}`,
				at: new Date(year, 4, 10, 12, i).getTime(),
				messages: [{ key: "question", role: "user", content: "Question" }],
			});
		}
	}
	await page.goto("/");
	const list = sidebar(page);
	const headings = list.getByRole("heading");
	await expect(headings).toHaveCount(2);
	await expect(list.getByRole("link")).toHaveCount(40);
	const box = await boxOf(list);
	const [first, second] = [headings.nth(0), headings.nth(1)];

	await list.evaluate((e) => e.scrollTo(0, 200));
	expect((await boxOf(first)).y).toBe(box.y);
	// Nothing of the rows under it can be reached.
	const covered = await first.evaluate((e) => {
		const { x, y, width, height } = e.getBoundingClientRect();
		return document.elementFromPoint(x + width / 2, y + height / 2) === e;
	});
	expect(covered).toBe(true);

	// The next date pushes the one before it out.
	const { y } = await boxOf(second);
	await list.evaluate((e, by) => e.scrollBy(0, by), y - box.y - 10);
	expect((await boxOf(second)).y).toBeCloseTo(box.y + 10, 0);
	expect((await boxOf(first)).y).toBeLessThan(box.y);
	await list.evaluate((e) => e.scrollBy(0, 100));
	expect((await boxOf(second)).y).toBe(box.y);
});

test.describe("on a touch screen", () => {
	test.use({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
	});

	test("the rows have no menu button, and their titles reach the right end", async ({
		page,
		api,
	}) => {
		await createProject(api, LONG_NAME);
		await createConversation(api, { title: LONG_NAME });
		await page.goto("/");
		expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(
			true,
		);
		await page.getByRole("button", { name: "Open sidebar" }).tap();
		const sheet = page.getByRole("dialog", { name: "Sidebar" });
		await expect(sheet).toBeVisible();
		await animationsFinished(sheet);
		for (const list of [projectsSection(page), sidebar(page)]) {
			const item = list.getByRole("listitem");
			await expect(item).toHaveCount(1);
			await expect(item.getByRole("button")).toHaveCount(0);
			await expect(item.locator("button")).toBeHidden();
			const link = await boxOf(item.getByRole("link"));
			const text = item.getByRole("link").locator("span");
			expect(await text.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
				true,
			);
			const textBox = await boxOf(text);
			// The padding is that of the left side.
			expect(textBox.x + textBox.width).toBe(link.x + link.width - 8);
		}

		await sidebar(page).getByRole("link", { name: LONG_NAME }).tap();
		await expect(page).toHaveURL(/\/c\/[^/]+$/);
		await expect(sheet).toHaveCount(0);
	});
});
