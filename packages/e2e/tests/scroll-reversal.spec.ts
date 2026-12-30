import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	importConversation,
	postedMessage,
	sendAside,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	asidePane,
	mainThread,
	messageBox,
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

// The browser chooses what to scroll when the scrolling starts.
async function expectScrollsAfterTurn(
	page: Page,
	scroller: Locator,
): Promise<void> {
	await scroller.evaluate((e) => e.scrollTo(0, 0));
	const box = await scroller.boundingBox();
	if (box === null) throw new Error("Not visible");
	await dragDownThenUp(
		page,
		{ x: box.x + box.width / 2, y: box.y + 300 },
		{ down: 30, up: 100 },
	);
	await expect
		.poll(() => scroller.evaluate((e) => e.scrollTop))
		.toBeGreaterThan(50);
}

test.describe("with touch", () => {
	test.use({ hasTouch: true });

	test("a thread, an aside and the table of contents at their start scroll when the finger turns back", async ({
		page,
		api,
		llm,
	}) => {
		const { conversationId, messageIds } = await importConversation(api, {
			title: "Ferries",
			messages: Array.from({ length: 60 }, (_, i) => ({
				key: `message${i}`,
				role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
				content: `Message ${i}`,
			})),
		});
		llm.reply("In the morning.\n\n".repeat(80));
		const aside = await sendAside(
			api,
			conversationId,
			messageIds.message59 ?? "",
			"Message 59",
			"When?",
		);
		await waitForConversation(api, conversationId);
		const leaf = postedMessage(aside, "assistant").id;

		await page.goto(`/c/${conversationId}?aside=${leaf}`);
		await expect(asidePane(page).getByText("When?")).toBeAttached();
		await expect(mainThread(page).getByText("Message 58")).toBeAttached();
		await expectScrollsAfterTurn(page, mainThread(page));
		await expectScrollsAfterTurn(page, asidePane(page));

		await page.goto(`/c/${conversationId}`);
		await mainThread(page)
			.getByRole("button", { name: "Table of contents" })
			.click();
		const toc = page.getByRole("navigation", { name: "Table of contents" });
		await expect(toc.getByText("Message 58")).toBeAttached();
		await animationsFinished(toc);
		await expectScrollsAfterTurn(page, toc);
	});
});

// Neither the wheel's nor Safari's choice of what to scroll can be tested
// here, so this checks only the style that they depend on.
test("the sidebar's lists and the page keep the scrolling started in them", async ({
	page,
	api,
}) => {
	await createProject(api, "Garden");
	await createConversation(api, { title: "Roses" });
	await page.goto("/");
	await expect(projectsSection(page).getByRole("link")).toHaveCount(1);
	await expect(sidebar(page).getByRole("link")).toHaveCount(1);
	for (const scroller of [
		projectsSection(page).locator("section"),
		sidebar(page),
		page.getByRole("main"),
	]) {
		await expect(scroller).toHaveCSS("overscroll-behavior-y", "contain");
	}
	// Else the panes do not bounce at their ends in Chromium.
	await expect(page.locator("html")).toHaveCSS("overscroll-behavior", "auto");
});

// Chromium on macOS ignores these keys in a text field whose pane contains its
// scrolling.
test("Home and End move the caret in a thread's text box", async ({
	page,
	api,
}) => {
	const { id } = await createConversation(api, { title: "Roses" });
	await page.goto(`/c/${id}`);
	const box = messageBox(page);
	await box.fill("When do they bloom?");
	const caret = () =>
		box.evaluate((e) => e instanceof HTMLTextAreaElement && e.selectionStart);
	await page.keyboard.press("Home");
	await expect.poll(caret).toBe(0);
	await page.keyboard.press("End");
	await expect.poll(caret).toBe("When do they bloom?".length);
	await expect(mainThread(page)).toHaveCSS("overscroll-behavior-y", "contain");
});
