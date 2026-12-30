import type { Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	mainThread,
	projectsSection,
	sidebar,
} from "../src/ui.ts";

// Moves a finger down and then up again without lifting it, by 5px a step.
async function dragDownThenUp(
	page: Page,
	from: { x: number; y: number },
	{ down, up }: { down: number; up: number },
): Promise<void> {
	const client = await page.context().newCDPSession(page);
	const { x } = from;
	let { y } = from;
	const touch = (type: "touchStart" | "touchMove") =>
		client.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x, y }] });
	await touch("touchStart");
	for (let moved = 0; moved < down; moved += 5) {
		y += 5;
		await touch("touchMove");
	}
	for (let moved = 0; moved < up; moved += 5) {
		y -= 5;
		await touch("touchMove");
	}
	await client.send("Input.dispatchTouchEvent", {
		type: "touchEnd",
		touchPoints: [],
	});
}

test.describe("with touch", () => {
	test.use({ hasTouch: true });

	// The browser chooses what to scroll when the scrolling starts.
	test("the table of contents at its start scrolls when the finger turns back", async ({
		page,
		api,
	}) => {
		const { conversationId } = await importConversation(api, {
			title: "Ferries",
			messages: Array.from({ length: 60 }, (_, i) => ({
				key: `message${i}`,
				role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
				content: `Message ${i}`,
			})),
		});
		await page.goto(`/c/${conversationId}`);
		await mainThread(page)
			.getByRole("button", { name: "Table of contents" })
			.click();
		const toc = page.getByRole("navigation", { name: "Table of contents" });
		await expect(toc.getByText("Message 58")).toBeAttached();
		await animationsFinished(toc);
		await toc.evaluate((e) => e.scrollTo(0, 0));
		const box = await toc.boundingBox();
		if (box === null) throw new Error("Not visible");
		await dragDownThenUp(
			page,
			{ x: box.x + box.width / 2, y: box.y + 300 },
			{ down: 30, up: 100 },
		);
		await expect
			.poll(() => toc.evaluate((e) => e.scrollTop))
			.toBeGreaterThan(50);
	});
});

// Neither the wheel's nor Safari's choice of what to scroll can be tested
// here, so this checks only the style that they depend on.
test("the sidebar's lists keep the scrolling started in them", async ({
	page,
	api,
}) => {
	await createProject(api, "Garden");
	await createConversation(api, { title: "Roses" });
	await page.goto("/");
	await expect(projectsSection(page).getByRole("link")).toHaveCount(1);
	await expect(sidebar(page).getByRole("link")).toHaveCount(1);
	for (const list of [
		projectsSection(page).locator("section"),
		sidebar(page),
	]) {
		await expect(list).toHaveCSS("overscroll-behavior-y", "contain");
	}
});
