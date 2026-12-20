import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { animationsFinished, asidePane, mainThread } from "../src/ui.ts";

const COUNT = 4;

// A reply with two sections of long paragraphs, the second with a
// subsection.
function reply(n: number): string {
	const paragraph = (i: number) =>
		`Answer ${n}, paragraph ${i}, ${"with enough words to wrap over a few lines of the thread ".repeat(4)}`;
	return [
		`## Part ${n}.1`,
		paragraph(1),
		paragraph(2),
		`## Part ${n}.2`,
		paragraph(3),
		`### Detail ${n}`,
		paragraph(4),
		paragraph(5),
	].join("\n\n");
}

// The conversation's id and its replies' ids.
async function seedConversation(
	api: ApiClient,
	llm: FakeLlm,
): Promise<{ id: string; replyIds: string[] }> {
	const conversation = await createConversation(api, { title: "Long chat" });
	const replyIds: string[] = [];
	let parentId: string | null = null;
	for (let n = 1; n <= COUNT; n++) {
		llm.reply(reply(n));
		const posted = await sendMessage(
			api,
			conversation.id,
			parentId,
			`Question ${n}`,
		);
		parentId = postedMessage(posted, "assistant").id;
		replyIds.push(parentId);
		await waitForConversation(api, conversation.id);
	}
	return { id: conversation.id, replyIds };
}

function tocButton(page: Page): Locator {
	return page.getByRole("button", { name: "Table of contents" });
}

function toc(page: Page): Locator {
	return page.getByRole("navigation", { name: "Table of contents" });
}

function heading(page: Page, name: string): Locator {
	return mainThread(page).getByRole("heading", { name, exact: true });
}

// How far the top of `target` is below the bottom of the thread's sticky
// header.
async function belowHeader(page: Page, target: Locator): Promise<number> {
	const header = await mainThread(page).locator("header").first().boundingBox();
	const box = await target.boundingBox();
	if (header === null || box === null) throw new Error("Not visible");
	return box.y - (header.y + header.height);
}

async function expectJustBelowHeader(page: Page, target: Locator) {
	await expect.poll(() => belowHeader(page, target)).toBeGreaterThanOrEqual(0);
	const offset = await belowHeader(page, target);
	expect(offset).toBeLessThanOrEqual(40);
	await expect(target).toBeInViewport();
}

test.describe("the table of contents", () => {
	let id: string;
	let replyIds: string[];

	test.beforeEach(async ({ api, llm }) => {
		({ id, replyIds } = await seedConversation(api, llm));
	});

	test("scrolls the thread to a heading below its header", async ({ page }) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		await expect(tocButton(page)).toHaveAttribute("aria-pressed", "true");

		const entry = toc(page).getByRole("button", {
			name: "Part 2.2",
			exact: true,
		});
		await entry.click();
		await expectJustBelowHeader(page, heading(page, "Part 2.2"));
		await expect(entry).toHaveAttribute("aria-current", "location");

		await toc(page)
			.getByRole("button", { name: "Question 3", exact: true })
			.click();
		const question = mainThread(page)
			.getByRole("article", { name: "User message" })
			.filter({ hasText: "Question 3" });
		await expectJustBelowHeader(page, question);
	});

	test("marks the entry being read as the thread scrolls", async ({ page }) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		const current = toc(page).locator('[aria-current="location"]');
		await expect(current).toHaveCount(1);

		await mainThread(page).evaluate((element) => {
			element.scrollTop = 0;
		});
		await expect(current).toHaveText("Question 1");

		await heading(page, "Part 3.1").evaluate((element) =>
			element.scrollIntoView({ block: "start" }),
		);
		await expect(current).toHaveText("Part 3.1");

		await heading(page, "Detail 1").evaluate((element) =>
			element.scrollIntoView({ block: "start" }),
		);
		await expect(current).toHaveText("Detail 1");
	});

	test("opens in a sheet over a shown aside", async ({ api, llm, page }) => {
		llm.reply("About the first part.");
		const aside = await sendAside(
			api,
			id,
			replyIds[0] ?? "",
			"Answer 1, paragraph 1",
			"Explain this",
		);
		const asideId = postedMessage(aside, "user").id;
		await waitForConversation(api, id);

		await page.goto(`/c/${id}?aside=${asideId}`);
		await expect(
			asidePane(page).getByText("About the first part."),
		).toBeVisible();
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await expect(toc(page)).toHaveCount(0);

		await tocButton(page).click();
		const sheet = page.getByRole("dialog", { name: "Table of contents" });
		await expect(sheet).toBeVisible();
		await animationsFinished(sheet);
		await sheet.getByRole("button", { name: "Part 2.2", exact: true }).click();

		await expect(sheet).toHaveCount(0);
		await expectJustBelowHeader(page, heading(page, "Part 2.2"));
		await expect(page).toHaveURL(new RegExp(`aside=${asideId}`));
		await expect(asidePane(page)).toBeVisible();
	});

	test.describe("on a narrow screen", () => {
		test.use({ viewport: { width: 600, height: 900 } });

		test("opens in a sheet that closes on choosing an entry", async ({
			page,
		}) => {
			await page.goto(`/c/${id}`);
			await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
			await expect(toc(page)).toHaveCount(0);

			await tocButton(page).click();
			const sheet = page.getByRole("dialog", { name: "Table of contents" });
			await expect(sheet).toBeVisible();
			await animationsFinished(sheet);
			await sheet
				.getByRole("button", { name: "Part 1.2", exact: true })
				.click();

			await expect(sheet).toHaveCount(0);
			await expectJustBelowHeader(page, heading(page, "Part 1.2"));
		});
	});
});
