import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	composer,
	sidebar,
	userMessages,
} from "../src/ui.ts";

test.describe("on a narrow screen", () => {
	test.use({ viewport: { width: 600, height: 900 } });

	test("opens the sidebar from the header and closes it on moving to a conversation", async ({
		page,
		api,
		llm,
	}) => {
		llm.reply("Hi there");
		const conversation = await createConversation(api, { title: "Greeting" });
		await sendMessage(api, conversation.id, null, "Hello");
		await waitForConversation(api, conversation.id);

		await page.goto("/");
		const open = page.getByRole("button", { name: "Open sidebar" });
		await expect(open).toBeVisible();
		await expect(sidebar(page)).toHaveCount(0);

		await open.click();
		const sheet = page.getByRole("dialog", { name: "Sidebar" });
		await expect(sheet).toBeVisible();
		await animationsFinished(sheet);
		await sheet.getByRole("link", { name: "Greeting" }).click();

		await expect(page).toHaveURL(new RegExp(`/c/${conversation.id}$`));
		await expect(sheet).toHaveCount(0);
		await expect(userMessages(page).getByText("Hello")).toBeVisible();
		// The header strip stays above the page, and the composer within the view.
		await expect(open).toBeInViewport();
		const box = await composer(page).boundingBox();
		if (box === null) throw new Error("No composer box");
		expect(box.y + box.height).toBeLessThanOrEqual(900);
	});
});

test("shows the sidebar beside the page on a wide screen", async ({ page }) => {
	await page.goto("/");
	await expect(sidebar(page)).toBeVisible();
	await expect(page.getByRole("button", { name: "Open sidebar" })).toHaveCount(
		0,
	);
});
