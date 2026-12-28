import { writeFileSync } from "node:fs";
import { resolveDataPaths } from "@caw/core";
import type { Config } from "@caw/shared";
import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { e2eConfig } from "../src/server.ts";
import { assistantMessages, openComposerSettings } from "../src/ui.ts";

const LONG_NAME =
	"The research department's shared gateway to language models (Tokyo region)";
const LONG_ID = "research-department-shared-gateway-tokyo";
const LONG_MODEL =
	"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";

// The fake provider under a long name, beside one without a name.
function longNameConfig(llmURL: string): Config {
	const config = e2eConfig(llmURL);
	return {
		...config,
		providers: {
			...config.providers,
			[LONG_ID]: {
				type: "openai-compatible",
				name: LONG_NAME,
				baseURL: llmURL,
				models: [LONG_MODEL],
				headers: { "x-department": "research" },
			},
		},
	};
}

scene(
	"list",
	{
		checks: [
			"A provider with a display name shows it above a smaller, muted line with its ID, type and URL; one without shows its ID there instead.",
			"Long names and that line are cut off with an ellipsis before the Edit and Delete buttons.",
			"The rows of details (API key, models, headers) are aligned, and long values wrap within the card.",
		],
		config: longNameConfig,
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/settings/providers");
		const list = page.getByRole("list", { name: "Providers" });
		await expect(list.getByRole("listitem")).toHaveCount(2);
		await shot("", { around: [list] });
	},
);

scene(
	"page-headings",
	{
		checks: [
			"Add provider and Add preset are at the right of their page's title, of the same small size, whole and on one line.",
			"The title and the description under it are clear of the button.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		for (const [name, button] of [
			["providers", "Add provider"],
			["presets", "Add preset"],
		] as const) {
			await page.goto(`/settings/${name}`);
			const add = page.getByRole("button", { name: button });
			await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(1);
			await shot(name, {
				around: [page.getByRole("heading", { level: 1 }), add],
				margin: 60,
			});
		}
	},
);

scene(
	"dialog",
	{
		checks: [
			"On the wide screen Name and ID are side by side and Type is on the next row; on the narrow screen each field has a row of its own.",
			"Labels, fields and hints line up, and no text is cut off or outside the dialog.",
			"The buttons are at the dialog's bottom, over a border or background of their own when the fields scroll.",
			"When adding with nothing filled in, the errors are in red at their fields and beside the buttons.",
		],
		config: longNameConfig,
	},
	async ({ page, shot }) => {
		await page.goto("/settings/providers");
		await page
			.getByRole("listitem", { name: LONG_NAME })
			.getByRole("button", { name: "Edit" })
			.click();
		const edit = page.getByRole("dialog", { name: `Edit ${LONG_NAME}` });
		await expect(edit).toBeVisible();
		await shot("edit");
		await edit.getByRole("button", { name: "Cancel" }).click();
		await expect(edit).toBeHidden();

		await page.getByRole("button", { name: "Add provider" }).click();
		const add = page.getByRole("dialog", { name: "Add provider" });
		await add.getByLabel("Type", { exact: true }).click();
		await page.getByRole("option", { name: "OpenAI-compatible" }).click();
		await add.getByRole("button", { name: "Save" }).click();
		await expect(add.getByText("Fix the highlighted fields")).toBeVisible();
		await shot("add");
	},
);

scene(
	"long-names",
	{
		checks: [
			"The model column of the generations, on the wide screen, shows the start of the model's and the provider's names, each cut off with an ellipsis within the column.",
			"On the narrow screen, which has no model column, the conversation's menu shows both names whole above the items filtering by them, within the screen.",
			"The filter chips show the start of the names with an ellipsis, and their remove buttons.",
			"The settings editor's closed Provider field cuts the name off with an ellipsis before its arrow.",
			"The open list of providers shows the long name so that it can be told from the others, within the screen.",
		],
		config: longNameConfig,
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, api, shot, view }) => {
		const { id } = await createConversation(api, { title: "Long names" });
		await sendMessage(api, id, null, "Question");
		await waitForConversation(api, id);
		await sendMessage(api, id, null, "Another question", {
			provider: LONG_ID,
			model: LONG_MODEL,
		});
		await waitForConversation(api, id);

		await page.goto("/generations");
		const table = page.getByRole("table", { name: "Generations" });
		if (view === "dark-narrow") {
			await table.getByRole("button", { name: "Long names" }).first().click();
			const menu = page.getByRole("menu");
			await expect(menu).toContainText(LONG_MODEL);
			await shot("generations-menu", { around: [menu], margin: 60 });
		} else {
			await table.getByRole("button", { name: LONG_MODEL }).click();
		}
		await page.getByRole("menuitem", { name: "Filter by this model" }).click();
		const filters = page.getByRole("list", { name: "Filters" });
		await expect(filters.getByRole("listitem")).toHaveCount(2);
		await expect(table.getByRole("row")).toHaveCount(2);
		await shot("generations", { around: [filters, table] });

		await page.goto(`/c/${id}`);
		const dialog = await openComposerSettings(page);
		const field = dialog.getByRole("combobox", { name: "Provider" });
		await expect(field).toContainText(LONG_NAME);
		await shot("editor", { around: [dialog] });
		await field.click();
		await expect(page.getByRole("option")).toHaveCount(2);
		await shot("editor-options", {
			around: [page.getByRole("listbox")],
			margin: 60,
		});
	},
);

const CHATGPT_PROVIDERS = {
	"signed-in": "Work account",
	"needs-sign-in": "Old account",
	"signed-out": "Personal account",
};

scene(
	"chatgpt",
	{
		checks: [
			"Each ChatGPT provider shows its sign-in state on a row with its button (Sign out, or Continue with ChatGPT), aligned with the connection's row below.",
			"The states are told apart by their colors: signed in, expired and not signed in.",
			"The long email address does not run into the button.",
		],
		views: ["light-wide", "dark-wide", "dark-narrow"],
		config: (llmURL) => ({
			...e2eConfig(llmURL),
			providers: Object.fromEntries(
				Object.entries(CHATGPT_PROVIDERS).map(([id, name]) => [
					id,
					{ type: "chatgpt", name },
				]),
			),
		}),
	},
	async ({ page, server, shot }) => {
		const { chatgptAuthPath } = resolveDataPaths({
			dataDir: server.dataDir,
			env: {},
		});
		const now = Date.now();
		const providers = {
			"signed-in": {
				status: "signed-in",
				clientId: "client",
				subject: "subject",
				email: "a.person.with.a.long.name@research.example.com",
				idToken: "id-token",
				accessToken: "access-token",
				refreshToken: "refresh-token",
				expiresAt: now + 24 * 60 * 60 * 1000,
				earliestRefreshAt: now + 12 * 60 * 60 * 1000,
				scopes: [],
				savedAt: now,
			},
			"needs-sign-in": { status: "needs-sign-in", clientId: "client" },
		};
		writeFileSync(chatgptAuthPath, JSON.stringify({ providers }), {
			mode: 0o600,
		});
		await page.goto("/settings/providers");
		await expect(page.getByText(/^Signed in as/)).toBeVisible();
		await expect(page.getByText(/^Sign-in expired/)).toBeVisible();
		await expect(page.getByText("Not signed in")).toBeVisible();
		await shot("", { around: [page.getByRole("list", { name: "Providers" })] });
	},
);

function chatgptConfig(llmURL: string): Config {
	const config = e2eConfig(llmURL);
	return {
		...config,
		providers: { ...config.providers, plan: { type: "chatgpt" } },
	};
}

scene(
	"chatgpt-tab-blocked",
	{
		checks: [
			"Under the provider's row a muted line tells that the browser blocked the new tab, and Open the ChatGPT sign-in page after it is in the color of links, so that it can be told that it is one.",
		],
		views: ["light-wide", "dark-narrow"],
		config: chatgptConfig,
	},
	async ({ page, shot }) => {
		await page.addInitScript(() => {
			window.open = () => null;
		});
		await page.route("**/api/providers/plan/chatgpt/login", (route) =>
			route.fulfill({
				json: {
					authorizeUrl: "https://example.com/authorize",
					expiresAt: Date.now() + 600_000,
				},
			}),
		);
		await page.goto("/settings/providers");
		await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
		await expect(
			page.getByRole("link", { name: "Open the ChatGPT sign-in page" }),
		).toBeVisible();
		await shot("", { around: [page.getByRole("list", { name: "Providers" })] });
	},
);

scene(
	"chatgpt-errors",
	{
		checks: [
			"Each failed reply shows its message in a red box, with the link (Check your ChatGPT usage with an icon of an outside link, Open provider settings) under it.",
			"The links look like links and are readable on the red box, told from the message by their color; only the one under the pointer, in `pointed`, is underlined.",
		],
		views: ["light-wide", "dark-narrow"],
		config: chatgptConfig,
	},
	async ({ page, api, llm, shot }) => {
		const { id } = await createConversation(api, { title: "ChatGPT plan" });
		llm.replyError(
			429,
			"You have reached the usage limit of your ChatGPT plan. See https://chatgpt.com/settings/usage",
			"insufficient_quota",
		);
		const first = await sendMessage(api, id, null, "A question over the limit");
		await waitForConversation(api, id);
		const replyId = first.messages.find((m) => m.role === "assistant")?.id;
		await sendMessage(
			api,
			id,
			replyId ?? null,
			"A question without a sign-in",
			{
				provider: "plan",
				model: "gpt-5.5",
			},
		);
		await waitForConversation(api, id);
		await page.goto(`/c/${id}`);
		const replies = assistantMessages(page);
		await expect(
			page.getByRole("link", { name: "Check your ChatGPT usage" }),
		).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Open provider settings" }),
		).toBeVisible();
		await shot("", { around: [replies.first(), replies.last()] });
		await page.getByRole("link", { name: "Open provider settings" }).hover();
		await shot("pointed", { around: [replies.last()], zoom: true });
	},
);

scene(
	"chatgpt-callback",
	{
		checks: [
			"The page of a failed sign-in is readable: a heading, the reason and where to start again.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/auth/callback?error=access_denied&state=unknown");
		await expect(
			page.getByRole("heading", { name: "ChatGPT sign-in failed" }),
		).toBeVisible();
		await shot("", {
			around: [page.getByRole("heading"), page.getByRole("paragraph").last()],
			margin: 24,
		});
	},
);
