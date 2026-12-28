import type { Locator, Page } from "@playwright/test";
import { createConversation, createProject } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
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
