import {
	createConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";

test("searches conversations from the sidebar", async ({ page, api, llm }) => {
	const kyoto = await createConversation(api, { title: "Kyoto day trip" });
	llm.reply("The rapid train takes about thirty minutes.");
	const posted = await sendMessage(
		api,
		kyoto.id,
		null,
		"Which train goes from Osaka to Kyoto?",
	);
	await waitForConversation(api, kyoto.id);
	const other = await createConversation(api, { title: "Dinner ideas" });
	llm.reply("Try a vegetable curry.");
	await sendMessage(api, other.id, null, "What should I cook tonight?");
	await waitForConversation(api, other.id);

	await page.goto("/");
	const box = page.getByRole("searchbox", { name: "Search conversations" });
	await box.fill("kyoto");
	await box.press("Enter");

	await expect(page).toHaveURL(/\/search\?q=kyoto$/);
	const results = page.getByRole("list", { name: "Search results" });
	const cards = results.getByRole("listitem").filter({
		has: page.getByRole("heading"),
	});
	await expect(cards).toHaveCount(1);
	const title = cards.getByRole("link", { name: "Kyoto day trip" });
	await expect(title).toBeVisible();
	await expect(title.locator("mark")).toHaveText("Kyoto");
	await expect(results).not.toContainText("Dinner ideas");

	const hit = cards.getByRole("list", { name: "Hits" }).getByRole("link");
	await expect(hit).toHaveCount(1);
	await expect(hit).toContainText("Which train goes from Osaka to Kyoto?");
	await expect(hit.locator("mark")).toHaveText("Kyoto");
	const userMessage = postedMessage(posted, "user");
	await expect(hit).toHaveAttribute(
		"href",
		`/c/${kyoto.id}?hit=${userMessage.id}&q=kyoto`,
	);

	await hit.click();
	await expect(page).toHaveURL(
		new RegExp(`/c/${kyoto.id}\\?hit=${userMessage.id}&q=kyoto$`),
	);
	await expect(page.getByRole("article", { name: "User message" })).toHaveText(
		/Which train goes from Osaka to Kyoto\?/,
	);
});
