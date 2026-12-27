import type { ContentPart } from "@caw/shared";
import type { Locator } from "@playwright/test";
import {
	createConversation,
	importConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { addOpenAi, OPENAI_SETTINGS } from "../src/openai-site.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asidePane,
	assistantMessages,
	openGenerationDetails,
	send,
} from "../src/ui.ts";

const DIVIDER = "Earlier history compacted";

test("marks a compaction in the reply and what the next request leaves out", async ({
	api,
	page,
	site,
}) => {
	const answer = await addOpenAi(api, site);
	answer({ text: "The ferry leaves at seven." });
	const { id } = await createConversation(api, { title: "Ferries" });
	await sendMessage(api, id, null, "When does it leave?", OPENAI_SETTINGS);
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	await expect(assistantMessages(page)).toHaveCount(1);

	answer({ text: "Let me see." }, "compaction", { text: "At noon." });
	await send(page, "And when does it come back?");
	const reply = assistantMessages(page).last();
	await expect(reply.getByText("At noon.")).toBeVisible();
	const divider = reply.getByRole("button", { name: DIVIDER });
	await expect(divider).toBeVisible();
	const [before, mark, after] = await Promise.all(
		[reply.getByText("Let me see."), divider, reply.getByText("At noon.")].map(
			(locator) => locator.boundingBox(),
		),
	);
	expect(before?.y).toBeLessThan(mark?.y ?? 0);
	expect(mark?.y).toBeLessThan(after?.y ?? 0);

	answer({ text: "You are welcome." });
	await send(page, "Thanks");
	const last = assistantMessages(page).last();
	await expect(last.getByText("You are welcome.")).toBeVisible();
	await expect(last).toHaveAttribute("aria-busy", "false");
	const details = await openGenerationDetails(page, last);
	await details.getByRole("tab", { name: "Steps" }).click();
	const input = details.getByRole("list", { name: "Input" });
	await expect(
		input.getByRole("button", { name: "Not sent (compacted): text" }),
	).toHaveCount(4);
	await expect(
		input.getByRole("heading", { name: "Compacted history" }),
	).toHaveCount(1);
	await expect(input.getByText("Let me see.")).toHaveCount(0);
	await expect(input.getByText("At noon.")).toBeVisible();
});

const compaction: ContentPart = {
	type: "compaction",
	providerMetadata: { openai: { itemId: "cmp", encryptedContent: "enc" } },
};

// The divider is one line across the reply, its text between two rules.
async function expectWhole(reply: Locator) {
	const divider = reply.getByRole("button", { name: DIVIDER });
	await expect(divider).toBeVisible();
	const boxes = await divider.evaluate((button) => {
		const row = button.parentElement;
		const article = button.closest("article");
		if (row === null || article === null) throw new Error("Not in a reply");
		const box = (element: Element) => {
			const { left, right, width } = element.getBoundingClientRect();
			return { left, right, width };
		};
		return {
			article: box(article),
			items: [...row.children].map(box),
			overflow: button.scrollWidth - button.clientWidth,
		};
	});
	const { article, items, overflow } = boxes;
	expect(overflow).toBe(0);
	expect(items).toHaveLength(3);
	for (const item of items) expect(item.width).toBeGreaterThan(8);
	expect(items[0]?.left).toBeCloseTo(article.left, 0);
	expect(items[2]?.right).toBeCloseTo(article.right, 0);
}

test("keeps the divider whole at any width, and opens its tooltip in view", async ({
	api,
	page,
}) => {
	const { conversationId, messageIds } = await importConversation(api, {
		title: "Ferries",
		activeLeafKey: "reply",
		messages: [
			{ key: "ask", role: "user", content: "When does it leave?" },
			{
				key: "reply",
				role: "assistant",
				content: [compaction, { type: "text", text: "At seven." }],
			},
			{
				key: "aside",
				role: "user",
				content: "Sharp?",
				aside: { quote: "seven" },
			},
			{
				key: "aside-reply",
				role: "assistant",
				content: [compaction, { type: "text", text: "Yes." }],
			},
		],
	});
	for (const size of [
		{ width: 1280, height: 900 },
		{ width: 320, height: 700 },
	]) {
		await page.setViewportSize(size);
		await page.goto(`/c/${conversationId}`);
		const reply = assistantMessages(page);
		await expectWhole(reply);
		await reply.getByRole("button", { name: DIVIDER }).hover();
		const tooltip = page.locator("[data-slot=tooltip-content]");
		await expect(tooltip).toBeVisible();
		await animationsFinished(tooltip);
		const box = await tooltip.boundingBox();
		if (box === null) throw new Error("No tooltip");
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(size.width);

		await page.goto(`/c/${conversationId}?aside=${messageIds.aside}`);
		await animationsFinished(asidePane(page));
		await expectWhole(asideAssistantMessages(page));
	}
});

test("closes the divider's tooltip when the pointer leaves the page", async ({
	api,
	page,
}) => {
	const { conversationId } = await importConversation(api, {
		title: "Ferries",
		messages: [
			{ key: "ask", role: "user", content: "When does it leave?" },
			{
				key: "reply",
				role: "assistant",
				content: [compaction, { type: "text", text: "At seven." }],
			},
		],
	});
	await page.goto(`/c/${conversationId}`);
	const divider = assistantMessages(page).getByRole("button", {
		name: DIVIDER,
	});
	const tooltip = page.locator("[data-slot=tooltip-content]");
	await divider.hover();
	await expect(tooltip).toBeVisible();
	await page.mouse.move(-5, 300);
	await expect(tooltip).toHaveCount(0);

	await divider.hover();
	await expect(tooltip).toBeVisible();
	await animationsFinished(tooltip);
	await tooltip.hover();
	await nextFrames(page);
	await expect(tooltip).not.toHaveAttribute("data-state", "closed");
	await page.mouse.move(-5, 300);
	await expect(tooltip).toHaveCount(0);
});

test.describe("on a touch screen", () => {
	test.use({ hasTouch: true });

	test("opens the divider's tooltip with a tap", async ({ api, page }) => {
		const { conversationId } = await importConversation(api, {
			title: "Ferries",
			messages: [
				{ key: "ask", role: "user", content: "When does it leave?" },
				{
					key: "reply",
					role: "assistant",
					content: [compaction, { type: "text", text: "At seven." }],
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const reply = assistantMessages(page);
		const tooltip = page.locator("[data-slot=tooltip-content]");
		await reply.getByRole("button", { name: DIVIDER }).tap();
		await expect(tooltip).toBeVisible();
		await animationsFinished(tooltip);
		await expect(tooltip).toBeVisible();
		await reply.getByText("At seven.").tap();
		await expect(tooltip).toBeHidden();
	});
});
