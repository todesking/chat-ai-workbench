import type { Locator, Page } from "@playwright/test";
import { createConversation, createProject } from "../src/api.ts";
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
				button: item.locator("button"),
			};
		}

		test("shows while the pointer is on the row, without moving anything", async ({
			page,
		}) => {
			const { item, link, text, button } = row(page, LONG_NAME);
			const other = row(page, "Garden").button;
			await page.mouse.move(640, 5);
			await expect(button).toHaveCSS("opacity", "0");
			const boxes = async () => [
				await boxOf(item),
				await boxOf(link),
				await boxOf(text),
			];
			const before = await boxes();
			const [rowBox, , textBox] = before;
			const buttonBox = await boxOf(button);
			expect(rowBox?.height).toBe(32);
			expect(buttonBox).toMatchObject({ width: 32, height: 32 });
			expect(buttonBox.y).toBe(rowBox?.y);
			expect((textBox?.x ?? 0) + (textBox?.width ?? 0)).toBeLessThanOrEqual(
				buttonBox.x,
			);

			await text.hover();
			await expect(button).toHaveCSS("opacity", "1");
			await expect(other).toHaveCSS("opacity", "0");
			expect(await boxes()).toEqual(before);

			// The very corner of the row still belongs to the button.
			await page.mouse.move(
				buttonBox.x + buttonBox.width - 4,
				buttonBox.y + buttonBox.height - 4,
			);
			await expect(button).toHaveCSS("opacity", "1");
			await page.mouse.down();
			await page.mouse.up();
			await expect(page.getByRole("menu")).toBeVisible();
		});

		test("shows while it has the keyboard's focus", async ({ page }) => {
			const { link, button } = row(page, "Garden");
			await page.mouse.move(640, 5);
			await link.focus();
			await expect(button).toHaveCSS("opacity", "0");
			await page.keyboard.press("Tab");
			await expect(button).toBeFocused();
			await expect(button).toHaveCSS("opacity", "1");

			await page.keyboard.press("Enter");
			await expect(page.getByRole("menu")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("menu")).toHaveCount(0);
			await expect(button).toBeFocused();
			await expect(button).toHaveCSS("opacity", "1");

			await page.keyboard.press("Tab");
			await expect(button).not.toBeFocused();
			await expect(button).toHaveCSS("opacity", "0");
		});

		test("shows while its menu is open, and not once a press has closed it", async ({
			page,
		}) => {
			const { button } = row(page, "Garden");
			await button.click();
			const menu = page.getByRole("menu");
			await expect(menu).toBeVisible();
			await animationsFinished(menu);
			await page.mouse.move(640, 5);
			await expect(button).not.toBeFocused();
			await nextFrames(page);
			await animationsFinished(button);
			await expect(button).toHaveCSS("opacity", "1");

			await page.mouse.click(640, 5);
			await expect(menu).toHaveCount(0);
			await expect(button).toBeFocused();
			await expect(button).toHaveCSS("opacity", "0");
		});
	});
}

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
	test(`lines part the sidebar's lists on a screen ${width}px wide`, async ({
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
		const lines = page.getByRole("complementary").first().locator("hr");
		await expect(lines).toHaveCount(2);

		const boxes = () =>
			Promise.all(
				[
					projectsSection(page),
					lines.nth(0),
					conversations,
					lines.nth(1),
					page.getByRole("navigation", { name: "Pages" }),
				].map(boxOf),
			);
		const before = await boxes();
		const gaps = before
			.slice(1)
			.map((box, i) => box.y - (before[i]?.y ?? 0) - (before[i]?.height ?? 0));
		expect(new Set(gaps)).toEqual(new Set([16]));
		expect(before[1]).toMatchObject({ height: 1, width: before[0]?.width });
		expect(before[3]).toMatchObject({ height: 1, width: before[0]?.width });

		// Only the conversations scroll.
		await conversations.getByRole("link").last().scrollIntoViewIfNeeded();
		expect(await conversations.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
		expect(await boxes()).toEqual(before);
	});
}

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
