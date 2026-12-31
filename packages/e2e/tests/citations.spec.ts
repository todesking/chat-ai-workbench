import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	importConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { dragSelect, nextFrames } from "../src/selection.ts";
import { SITE_HOST } from "../src/tool-fetch.ts";
import {
	asideAssistantMessages,
	asideDraftText,
	asidePane,
	askButton,
	askMessageBox,
	assistantMessages,
} from "../src/ui.ts";

const MARKER =
	"\ue200cite\ue202turn0search0\ue202turn0search1\ue202L8-L13\ue201";
const UNKNOWN = "\ue200cite\ue202turn9search9\ue201";

// Adds a question and a reply with sources (as an import would) without
// generating anything, and an aside about `asideQuote` when given, and opens
// the conversation.
async function openCitedReply(page: Page, api: ApiClient, asideQuote?: string) {
	const conversation = await createConversation(api, { title: "Citations" });
	const question = await parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversation.id },
			json: {
				parentId: null,
				message: {
					role: "user",
					content: [{ type: "text", text: "Is Rust fast?" }],
				},
			},
		}),
	);
	const reply = await parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversation.id },
			json: {
				parentId: postedMessage(question, "user").id,
				message: {
					role: "assistant",
					content: [
						{
							type: "text",
							text: `Rust is fast. ${MARKER} And safe.\n\nUnverified claim.${UNKNOWN}`,
						},
						{
							type: "source",
							sourceId: "turn0search0",
							url: "https://www.rust-lang.org/",
							title: "Rust Programming Language",
							snippet: "A language empowering everyone",
							attribution: "Rust",
						},
						{
							type: "source",
							sourceId: "turn0search1",
							url: "https://doc.rust-lang.org/book/",
							title: "The Rust Book",
						},
					],
				},
			},
		}),
	);
	if (asideQuote !== undefined) {
		const { id } = postedMessage(reply, "assistant");
		await sendAside(api, conversation.id, id, asideQuote, "Tell me more");
		await waitForConversation(api, conversation.id);
	}
	await page.goto(`/c/${conversation.id}`);
	return assistantMessages(page).first();
}

test("shows citations as chips listing their sources", async ({
	page,
	api,
}) => {
	const message = await openCitedReply(page, api);
	const chip = message.getByRole("button", {
		name: "Citation: Rust +1 (L8-L13)",
	});
	await expect(chip).toBeVisible();
	await expect(message).not.toContainText("\ue200");

	await chip.click();
	const sources = page.getByRole("list", { name: "Sources" });
	const link = sources.getByRole("link", { name: "Rust Programming Language" });
	await expect(link).toHaveAttribute("href", "https://www.rust-lang.org/");
	await expect(link).toHaveAttribute("target", "_blank");
	await expect(sources).toContainText("A language empowering everyone");
	await expect(
		sources.getByRole("link", { name: "The Rust Book" }),
	).toHaveAttribute("href", "https://doc.rust-lang.org/book/");
	await page.keyboard.press("Escape");
	await expect(sources).toBeHidden();

	await message.getByRole("button", { name: "Citation: turn9search9" }).click();
	await expect(page.getByRole("list", { name: "Sources" })).toContainText(
		"Source not found: turn9search9",
	);
});

test("names the source of a tool result as soon as a reply cites it", async ({
	page,
	api,
	llm,
	site,
}) => {
	const tools = { tools: { web_fetch: {} } };
	const url = site.url("/ferries");
	site.page("/ferries", "The ferry leaves at seven.", "text/plain");
	const conversation = await createConversation(api, { title: "Ferries" });
	llm.replyToolCalls([{ name: "web_fetch", arguments: { url } }]);
	const answering = llm.replyStream();
	const posted = await sendMessage(api, conversation.id, null, "When?", tools);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	const named = page.getByRole("button", { name: `Citation: ${SITE_HOST}` });
	const chip = reply.locator(named);

	await answering.send("At seven.\ue200cite\ue202turn0");
	await expect(reply.getByText("At seven.")).toBeVisible();
	await expect(chip).toHaveCount(0);
	await answering.send("url0\ue201 Be early.");
	await expect(chip).toBeVisible();
	// The text goes on in the same paragraph.
	const paragraph = reply.getByRole("paragraph").filter({ has: named });
	await expect(paragraph).toContainText(/^At seven\..+Be early\.$/);
	await expect(reply).toHaveAttribute("aria-busy", "true");

	await answering.finish();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expect(paragraph).toContainText(/^At seven\..+Be early\.$/);
	await chip.click();
	const link = page.getByRole("list", { name: "Sources" }).getByRole("link");
	await expect(link).toHaveAttribute("href", url);
	await page.keyboard.press("Escape");

	// A later reply cites the same result without running the tool again.
	llm.reply("Seven, as said.\ue200cite\ue202turn0url0\ue201");
	await sendMessage(
		api,
		conversation.id,
		postedMessage(posted, "assistant").id,
		"Sure?",
		tools,
	);
	await waitForConversation(
		api,
		conversation.id,
		(c) => c.messages.length === 4,
	);
	await page.reload();
	await expect(chip).toBeVisible();
	await expect(assistantMessages(page).last().locator(named)).toBeVisible();
});

test("quotes a citation whole in a selection across it", async ({
	page,
	api,
}) => {
	const message = await openCitedReply(page, api);
	await expect(
		message.getByRole("button", { name: /^Citation: Rust/ }),
	).toBeVisible();
	await dragSelect(page, message, "fast.", "And");
	await askButton(page).click();
	await expect(askMessageBox(page)).toHaveValue(
		asideDraftText(`fast. ${MARKER} And`),
	);
});

test("opens the sources, not the aside, from a citation in an aside's mark", async ({
	page,
	api,
}) => {
	const message = await openCitedReply(page, api, `fast. ${MARKER} And`);
	const mark = message.locator("mark").filter({ hasText: "And" });
	await expect(mark).toBeVisible();
	const chip = message.locator("mark").getByRole("button", {
		name: /^Citation: Rust/,
	});
	await chip.click();
	const sources = page.getByRole("list", { name: "Sources" });
	await expect(
		sources.getByRole("link", { name: "The Rust Book" }),
	).toBeVisible();
	await nextFrames(page);
	await expect(asidePane(page)).toHaveCount(0);
	await expect(page).not.toHaveURL(/aside=/);
	await page.keyboard.press("Escape");
	await expect(sources).toBeHidden();
	await expect(asidePane(page)).toHaveCount(0);

	// The text around it opens the aside.
	await mark.getByText("And").click();
	await expect(asidePane(page)).toBeVisible();
});

const IDS = Array.from({ length: 15 }, (_, i) => `turn0search${i}`);

const MANY_SOURCED = [
	{
		type: "text" as const,
		text: `Many sources. \ue200cite\ue202${IDS.join("\ue202")}\ue201`,
	},
	...IDS.map((sourceId, i) => ({
		type: "source" as const,
		sourceId,
		url: `https://site${i}.example.net/`,
		title: `Page ${i + 1}`,
	})),
];

// The chip's list is longer than the screen: its last source is reached by the
// wheel and by the keyboard.
async function expectScrollableSources(page: Page, chip: Locator) {
	const sources = page.getByRole("list", { name: "Sources" });
	const last = sources.getByRole("link", { name: "Page 15" });

	await chip.click();
	await expect(sources).toBeVisible();
	await expect(last).not.toBeInViewport();
	await sources.getByRole("link", { name: "Page 2", exact: true }).hover();
	await page.mouse.wheel(0, 5000);
	await expect(last).toBeInViewport({ ratio: 1 });
	await page.keyboard.press("Escape");
	await expect(sources).toBeHidden();

	await chip.press("Enter");
	await expect(sources).toBeVisible();
	await expect(last).not.toBeInViewport();
	for (let i = 0; i < IDS.length; i++) await page.keyboard.press("Tab");
	await expect(last).toBeFocused();
	await expect(last).toBeInViewport({ ratio: 1 });
}

test("scrolls a list of sources longer than the screen", async ({
	page,
	api,
}) => {
	const { conversationId } = await importConversation(api, {
		title: "Many sources",
		messages: [
			{ key: "question", role: "user", content: "Sources?" },
			{ key: "answer", role: "assistant", content: MANY_SOURCED },
		],
	});
	await page.setViewportSize({ width: 1280, height: 600 });
	await page.goto(`/c/${conversationId}`);
	await expectScrollableSources(
		page,
		assistantMessages(page).getByRole("button", { name: /^Citation:/ }),
	);
});

test("scrolls a list of sources opened in the aside's sheet", async ({
	page,
	api,
}) => {
	const { conversationId, messageIds } = await importConversation(api, {
		title: "Many sources aside",
		activeLeafKey: "answer",
		messages: [
			{ key: "question", role: "user", content: "Sources?" },
			{ key: "answer", role: "assistant", content: "Yes." },
			{
				key: "aside",
				role: "user",
				content: "Which?",
				aside: { quote: "Yes." },
			},
			{ key: "asideAnswer", role: "assistant", content: MANY_SOURCED },
		],
	});
	await page.setViewportSize({ width: 390, height: 600 });
	await page.goto(`/c/${conversationId}?aside=${messageIds.asideAnswer}`);
	await expect(page.getByRole("dialog", { name: "Aside" })).toBeVisible();
	await expectScrollableSources(
		page,
		asideAssistantMessages(page).getByRole("button", { name: /^Citation:/ }),
	);
});
