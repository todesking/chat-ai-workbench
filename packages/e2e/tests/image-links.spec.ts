import type { Locator, Page } from "@playwright/test";
import { createConversation, sendMessage } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { dragSelect } from "../src/selection.ts";
import {
	asideDraftText,
	asideMessageBox,
	asidePane,
	askButton,
	assistantMessages,
	mainThread,
} from "../src/ui.ts";

const IMAGE = "![harbour view](https://images.example.com/harbour.jpg)";
const HEADING_IMAGE = "![old town](https://images.example.com/town.jpg)";

const REPLY = [
	`## Map of ${HEADING_IMAGE}`,
	`Before the picture ${IMAGE} after the picture.`,
	"See [the timetable](https://ferries.example.com/timetable).",
].join("\n\n");

function maskOfBefore(link: Locator): Promise<string> {
	return link.evaluate((a) => getComputedStyle(a, "::before").maskImage);
}

// The texts highlighted as search matches.
function highlighted(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const texts: string[] = [];
		CSS.highlights.get("search-match")?.forEach((range) => {
			texts.push(range.toString());
		});
		return texts;
	});
}

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("marks image links with an icon that is not part of the text", async ({
	page,
	api,
	llm,
}) => {
	const blocked: string[] = [];
	page.on("console", (message) => {
		if (message.text().includes("Content Security Policy")) {
			blocked.push(message.text());
		}
	});
	const conversation = await createConversation(api, { title: "Pictures" });
	llm.reply(REPLY);
	await sendMessage(api, conversation.id, null, "Show the harbour");
	await page.goto(`/c/${conversation.id}?q=view`);
	const reply = assistantMessages(page);

	const image = reply.getByRole("link", { name: "harbour view" });
	expect(await maskOfBefore(image)).toContain("data:image/svg+xml");
	const pageLink = reply.getByRole("link", { name: "the timetable" });
	expect(await maskOfBefore(pageLink)).toBe("none");
	// The icon takes room before the text.
	const indent = await image.evaluate((a) => {
		const range = document.createRange();
		range.selectNodeContents(a);
		return range.getBoundingClientRect().left - a.getBoundingClientRect().left;
	});
	expect(indent).toBeGreaterThan(10);

	await expect.poll(() => highlighted(page)).toEqual(["view"]);

	await page.getByRole("button", { name: "Table of contents" }).click();
	await expect(
		page
			.getByRole("navigation", { name: "Table of contents" })
			.getByRole("button", { name: "Map of old town", exact: true }),
	).toBeVisible();

	await reply.getByRole("button", { name: "Copy", exact: true }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(REPLY);

	await dragSelect(page, mainThread(page), "the picture", "after");
	await askButton(page).click();
	const quote = `the picture ${IMAGE} after`;
	await expect(asideMessageBox(page)).toHaveValue(asideDraftText(quote));

	llm.reply("It is the harbour.");
	await asideMessageBox(page).press("End");
	await asideMessageBox(page).pressSequentially("Which one?");
	await asideMessageBox(page).press("ControlOrMeta+Enter");
	await expect(asidePane(page)).toContainText("It is the harbour.");
	const mark = reply.locator("mark");
	await expect(mark).toHaveText("the picture harbour view after");
	expect(await maskOfBefore(mark.getByRole("link"))).toContain("data:");
	expect(blocked).toEqual([]);
});
