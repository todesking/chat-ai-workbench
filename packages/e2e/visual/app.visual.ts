import { parseResponse } from "hono/client";
import { createConversation, sendMessage } from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { openReply, scene } from "../src/scene.ts";
import { openComposerSettings, openGenerationDetails } from "../src/ui.ts";

const REPLY =
	"A reply with `code`, a [link](https://example.com/) and:\n\n```ts\nconst answer: number = 42; // the answer\n```";

scene(
	"conversation",
	{
		checks: [
			"All text, icons and borders are visible against what is behind them, and no part is in the colors of the other scheme.",
			"The sidebar, the main thread, the user's messages and the composer are told apart.",
			"The failed reply's error is in a red readable on the background.",
			"The parts do not overlap, and nothing is cut off at the screen's edges.",
		],
	},
	async (context) => {
		const { api, llm, page, shot } = context;
		await parseResponse(
			api.api.projects.$post({ json: { name: "A project" } }),
		);
		await createConversation(api, { title: "Another conversation" });
		await openReply(context, REPLY, {
			title: "A conversation with a failed reply",
			prepare: async ({ conversationId, replyId }) => {
				llm.replyError(400, "The request was refused");
				await sendMessage(api, conversationId, replyId, "And one more?");
			},
		});
		await expect(
			page.getByText("The request was refused", { exact: true }),
		).toBeVisible();
		await shot();
	},
);

scene(
	"settings",
	{
		checks: [
			"Text, borders, buttons and the green of the connection's result are visible against what is behind them, in both color schemes.",
			"The Delete buttons are told apart from the other buttons by their red.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async ({ page, shot }) => {
		await page.goto("/settings/providers");
		await page.getByRole("button", { name: "Test connection" }).click();
		await expect(page.getByText(/^Connected/)).toBeVisible();
		await shot("", {
			around: [
				page.getByRole("navigation", { name: "Settings" }),
				page.getByRole("list", { name: "Providers" }),
			],
		});
	},
);

scene(
	"dialog",
	{
		checks: [
			"The dialog is centered over a dimmed page, with its title, close button, fields and buttons within it.",
			"The fields' borders, labels and placeholders are visible against the dialog.",
		],
	},
	async (context) => {
		await openReply(context, REPLY);
		const dialog = await openComposerSettings(context.page);
		await expect(dialog.getByText("System prompt")).toBeVisible();
		await context.shot();
	},
);

scene(
	"sheet",
	{
		checks: [
			"The sheet is attached to the right edge over a dimmed page, with its title and close button within it.",
			"The tab shown is told apart from the others, and the tabs' labels are not cut off.",
			"The table and the text of the sheet stay within it.",
		],
	},
	async (context) => {
		const { message } = await openReply(context, REPLY);
		const sheet = await openGenerationDetails(context.page, message);
		await expect(sheet.getByText("HTTP status")).toBeVisible();
		await context.shot();
	},
);

scene(
	"menu-and-tooltip",
	{
		checks: [
			"The menu is beside its button, over the page, with a visible border or shadow and its icons and labels aligned.",
			"The menu item under the pointer is highlighted.",
			"The tooltip names the hovered button, does not cover it, and its arrow points at it.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		const { message } = await openReply(context, REPLY);
		const details = message.getByRole("button", { name: "Generation details" });
		await details.hover();
		const tooltip = page.locator("[data-slot=tooltip-content]");
		await expect(tooltip).toBeVisible();
		await shot("tooltip", { around: [message, tooltip] });
		await message.getByRole("button", { name: "Regenerate" }).click();
		const item = page.getByRole("menuitem", {
			name: "Regenerate with changes…",
		});
		await item.hover();
		await shot("menu", { around: [page.getByRole("menu")], margin: 120 });
	},
);

scene(
	"select",
	{
		checks: [
			"The closed select shows its value and an arrow within its border.",
			"The open list is over the page at the select, with its options whole, the chosen one marked and the one under the pointer highlighted.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/settings/general");
		const select = page.getByRole("combobox", { name: "Send messages with" });
		await shot("closed", { around: [select] });
		await select.click();
		await page.getByRole("option").last().hover();
		await shot("open", {
			around: [page.getByRole("listbox")],
			margin: 80,
		});
	},
);
