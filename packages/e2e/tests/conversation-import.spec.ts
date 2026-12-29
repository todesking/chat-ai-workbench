import type { Locator } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { selectedText } from "../src/selection.ts";
import {
	animationsFinished,
	assistantMessages,
	mainThread,
	sidebar,
} from "../src/ui.ts";

// Imports a conversation last updated at noon of the given local day.
async function importOfDay(
	api: ApiClient,
	title: string,
	year: number,
	month: number,
	day: number,
) {
	return importConversation(api, {
		title,
		at: new Date(year, month - 1, day, 12).getTime(),
		messages: [
			{ key: "question", role: "user", content: `Question of ${title}` },
			{
				key: "answer",
				role: "assistant",
				content: `Answer of ${title}`,
				model: "gpt-4o",
			},
		],
	});
}

test("lists imported conversations at their original dates in the sidebar", async ({
	page,
	api,
}) => {
	await importOfDay(api, "May notes", 2024, 5, 10);
	await createConversation(api, { title: "New chat today" });
	await importOfDay(api, "March trip", 2024, 3, 5);
	await page.goto("/");
	const links = sidebar(page).getByRole("link");
	await expect(links).toHaveText(["New chat today", "May notes", "March trip"]);

	// Also into the list that is shown.
	await importOfDay(api, "April plan", 2024, 4, 2);
	const titles = ["New chat today", "May notes", "April plan", "March trip"];
	await expect(links).toHaveText(titles);
	await expect(sidebar(page).getByRole("heading", { level: 2 })).toHaveText([
		"Today",
		"May 10, 2024",
		"Apr 2, 2024",
		"Mar 5, 2024",
	]);
	await expect(
		sidebar(page)
			.getByRole("region", { name: "Apr 2, 2024" })
			.getByRole("link", { name: "April plan" }),
	).toBeVisible();

	// Reading one leaves it there.
	await links.filter({ hasText: "April plan" }).click();
	await expect(assistantMessages(page)).toContainText("Answer of April plan");
	await page.reload();
	await expect(assistantMessages(page)).toContainText("Answer of April plan");
	await expect(links).toHaveText(titles);
});

test.describe("the source of a conversation on a narrow screen", () => {
	test.use({
		viewport: { width: 390, height: 800 },
		permissions: ["clipboard-read", "clipboard-write"],
	});

	const SOURCE_ID = `68f1a2b3-c4d5-8001-9e6f-${"0123456789ab".repeat(4)}`;

	async function rect(locator: Locator) {
		const box = await locator.boundingBox();
		if (box === null) throw new Error("Not visible");
		return { ...box, right: box.x + box.width, bottom: box.y + box.height };
	}

	test("is cut off below the title and copied whole", async ({ page, api }) => {
		const project = await createProject(api, "Coast survey");
		const { conversationId } = await importConversation(api, {
			title: "How do the ferries run in the rainy season of the islands?",
			projectId: project.id,
			source: { service: "chatgpt", id: SOURCE_ID },
			messages: [{ key: "question", role: "user", content: "Ferries?" }],
		});
		const header = mainThread(page).locator("header");
		const line = header.getByTitle(`Imported from ChatGPT · ${SOURCE_ID}`);
		const clear = header.getByRole("button", { name: "Clear search" });
		for (const search of ["", "?q=ferries"]) {
			await page.goto(`/c/${conversationId}${search}`);
			await expect(line).toBeVisible();
			await expect(
				header.getByRole("link", { name: project.name }),
			).toBeVisible();
			await expect(clear).toHaveCount(search === "" ? 0 : 1);

			expect(
				await line.evaluate((e) => e.scrollWidth - e.clientWidth),
			).toBeGreaterThan(0);
			expect(
				await mainThread(page).evaluate((e) => e.scrollWidth - e.clientWidth),
			).toBe(0);
			const box = await rect(header);
			const text = await rect(line);
			expect(text.x).toBeGreaterThanOrEqual(box.x);
			expect(text.right).toBeLessThanOrEqual(box.right);
			expect(text.bottom).toBeLessThanOrEqual(box.bottom);
			for (const above of [
				header.getByRole("heading", { level: 1 }),
				header.getByRole("button", { name: "Table of contents" }),
				header.getByRole("button", { name: "Generations" }),
				header.getByRole("button", { name: "Conversation actions" }),
			]) {
				expect((await rect(above)).bottom).toBeLessThanOrEqual(text.y);
			}
			if (search !== "") {
				expect((await rect(clear)).y).toBeGreaterThanOrEqual(text.bottom);
			}
		}

		await line.getByText(SOURCE_ID).click({ position: { x: 20, y: 5 } });
		expect(await selectedText(page)).toBe(SOURCE_ID);
		await page.keyboard.press("ControlOrMeta+c");
		await expect
			.poll(() => page.evaluate(() => navigator.clipboard.readText()))
			.toBe(SOURCE_ID);
	});

	test("does not cover what the table of contents goes to", async ({
		page,
		api,
	}) => {
		const paragraphs = Array.from(
			{ length: 12 },
			(_, i) => `Paragraph ${i + 1} about the history of the islands.`,
		).join("\n\n");
		const { conversationId } = await importConversation(api, {
			title: "Islands",
			source: { service: "chatgpt", id: SOURCE_ID },
			messages: [
				{ key: "question", role: "user", content: "Tell me more" },
				{
					key: "answer",
					role: "assistant",
					content: [1, 2, 3]
						.map((n) => `## Part ${n}\n\n${paragraphs}`)
						.join("\n\n"),
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		await expect(
			mainThread(page).getByTitle(`Imported from ChatGPT · ${SOURCE_ID}`),
		).toBeVisible();
		const heading = mainThread(page).getByRole("heading", { name: "Part 2" });
		await expect(heading).toBeAttached();

		await page.getByRole("button", { name: "Table of contents" }).click();
		const sheet = page.getByRole("dialog", { name: "Table of contents" });
		await animationsFinished(sheet);
		await sheet.getByRole("button", { name: "Part 2", exact: true }).click();
		await expect(sheet).toHaveCount(0);
		const header = mainThread(page).locator("header");
		const belowHeader = async () =>
			(await rect(heading)).y - (await rect(header)).bottom;
		await expect.poll(belowHeader).toBeLessThanOrEqual(40);
		expect(await belowHeader()).toBeGreaterThanOrEqual(0);
		await expect(heading).toBeInViewport({ ratio: 1 });
	});
});
