import type { Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	postedMessage,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { dragSelect } from "../src/selection.ts";
import {
	asideDraftText,
	asideMessageBox,
	askButton,
	assistantMessages,
} from "../src/ui.ts";

const MARKER =
	"\ue200cite\ue202turn0search0\ue202turn0search1\ue202L8-L13\ue201";
const UNKNOWN = "\ue200cite\ue202turn9search9\ue201";

// Adds a question and a reply with sources (as an import would) without
// generating anything, and opens the conversation.
async function openCitedReply(page: Page, api: ApiClient) {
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
	await parseResponse(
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
	await expect(asideMessageBox(page)).toHaveValue(
		asideDraftText(`fast. ${MARKER} And`),
	);
});
