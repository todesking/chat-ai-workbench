import type { Locator, Page } from "@playwright/test";
import { importConversation } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asidePane,
	assistantMessages,
	mainThread,
} from "../src/ui.ts";

// While it animates in, a tooltip can cover the edge of what it names. Stops
// the pointer near that edge, with a single move, and checks that the tooltip
// opens and stays.
async function expectShownFromEdge(
	page: Page,
	target: Locator,
	side: "top" | "bottom",
) {
	const tooltip = page.locator("[data-slot=tooltip-content]");
	const box = await target.boundingBox();
	if (box === null) throw new Error("Not visible");
	const x = box.x + box.width / 2;
	for (const distance of [2, 4, 6]) {
		await page.mouse.move(
			x,
			side === "top" ? box.y + distance : box.y + box.height - distance,
		);
		await expect(tooltip).toHaveAttribute("data-side", side);
		// Rejects if the tooltip closes meanwhile.
		await animationsFinished(tooltip);
		await nextFrames(page);
		await expect(tooltip).toHaveCount(1);
		await expect(tooltip).not.toHaveAttribute("data-state", "closed");
		await page.mouse.move(-5, box.y);
		await expect(tooltip).toHaveCount(0);
	}
}

test("shows a tooltip to a pointer that stops at the edge it opens from", async ({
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
				content: [
					{
						type: "compaction",
						providerMetadata: {
							openai: { itemId: "cmp", encryptedContent: "enc" },
						},
					},
					{ type: "text", text: "At seven." },
				],
			},
			{
				key: "aside",
				role: "user",
				content: "Sharp?",
				aside: { quote: "seven" },
			},
			{ key: "aside-reply", role: "assistant", content: "Yes." },
		],
	});
	await page.goto(`/c/${conversationId}`);
	const reply = assistantMessages(page);
	const note = reply.getByRole("button", { name: "Earlier history compacted" });
	await expect(note).toBeVisible();
	await expectShownFromEdge(
		page,
		mainThread(page).getByRole("button", { name: "Generations" }),
		"bottom",
	);
	await expectShownFromEdge(
		page,
		page.getByRole("button", { name: "Attach files" }),
		"top",
	);
	await expectShownFromEdge(page, note, "top");

	// In a sheet, which takes the pointer from everything outside it.
	await page.setViewportSize({ width: 390, height: 800 });
	await page.goto(`/c/${conversationId}?aside=${messageIds.aside}`);
	await animationsFinished(asidePane(page));
	await expectShownFromEdge(
		page,
		asideAssistantMessages(page).getByRole("button", { name: "Copy" }),
		"top",
	);
});
