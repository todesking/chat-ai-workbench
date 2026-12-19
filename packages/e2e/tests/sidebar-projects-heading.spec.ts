import type { Locator } from "@playwright/test";
import { expect, test } from "../src/fixtures.ts";
import { projectsSection } from "../src/ui.ts";

// Colors of the element once its transitions have finished.
function colors(locator: Locator) {
	return locator.evaluate(async (element) => {
		await Promise.all(element.getAnimations().map((a) => a.finished));
		const style = getComputedStyle(element);
		return { background: style.backgroundColor, color: style.color };
	});
}

test("the Projects heading is highlighted on hover but not while open", async ({
	page,
}) => {
	await page.goto("/");
	const heading = projectsSection(page).getByRole("button", {
		name: "Projects",
	});
	await expect(heading).toHaveAttribute("aria-expanded", "true");
	await page.mouse.move(0, 0);
	const openIdle = await colors(heading);
	expect(openIdle.background).toBe("rgba(0, 0, 0, 0)");

	await heading.hover();
	await heading.click();
	await expect(heading).toHaveAttribute("aria-expanded", "false");
	const closedHover = await colors(heading);
	expect(closedHover.background).not.toBe(openIdle.background);

	await heading.click();
	await expect(heading).toHaveAttribute("aria-expanded", "true");
	await expect.poll(() => colors(heading)).toEqual(closedHover);
});
