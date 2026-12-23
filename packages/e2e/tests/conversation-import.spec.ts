import {
	type ApiClient,
	createConversation,
	importConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { assistantMessages, sidebar } from "../src/ui.ts";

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
