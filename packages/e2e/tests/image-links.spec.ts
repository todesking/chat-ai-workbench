import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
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

const WRAPPING = [
	"The ferry from the old harbour leaves twice a day, as ![Harbour view at dawn](https://images.example.com/harbour.jpg) shows.",
	"The marked sentence has ![a marked view](https://images.example.com/marked.jpg) in it.",
	"| Place | Picture |\n| --- | --- |\n| The fort by the sea | seen in ![the fort](https://images.example.com/fort.jpg) |",
	"Its address is ![](https://images.example.com/photos/2026/12/zanzibar-harbour-at-dawn-original-size.jpg) here.",
].join("\n\n");

test("keeps the icon on the line where the link's text starts", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Wrapping" });
	llm.reply(WRAPPING);
	const posted = await sendMessage(api, conversation.id, null, "Show them");
	await waitForConversation(api, conversation.id);
	llm.reply("Yes.");
	await sendAside(
		api,
		conversation.id,
		postedMessage(posted, "assistant").id,
		"The marked sentence has ![a marked view](https://images.example.com/marked.jpg) in it.",
		"Really?",
	);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page);
	await expect(reply.locator("mark").getByRole("link")).toHaveCount(1);
	// The icon adds nothing to the link's name.
	await expect(
		reply.getByRole("link", { name: "a marked view" }),
	).toHaveAccessibleName("a marked view");

	// The widths at which a link's first box, which holds the icon, is on
	// another line than the first character of its text.
	const separated = await reply
		.locator("[data-source-root]")
		.evaluate((root) => {
			const links = [...root.querySelectorAll<HTMLElement>("a.image-link")];
			const found: string[] = [];
			for (let width = 60; width <= 700; width++) {
				root.setAttribute("style", `width: ${width}px`);
				for (const link of links) {
					const text = document
						.createTreeWalker(link, NodeFilter.SHOW_TEXT)
						.nextNode();
					if (text === null) throw new Error("No text");
					const range = document.createRange();
					range.setStart(text, 0);
					range.setEnd(text, 1);
					const icon = link.getClientRects()[0];
					const first = range.getClientRects()[0];
					if (icon === undefined || first === undefined) {
						throw new Error("Not shown");
					}
					if (Math.abs(icon.top - first.top) > 4) {
						found.push(`${link.textContent} at ${width}px`);
					}
				}
			}
			return { count: links.length, found };
		});
	expect(separated).toEqual({ count: 4, found: [] });
});
