import type { Config } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import {
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { openReply, scene } from "../src/scene.ts";
import { DEFAULT_PRESET_ID, e2eConfig, PROVIDER } from "../src/server.ts";
import {
	asideAssistantMessages,
	asidePane,
	composer,
	modelField,
	modelSearch,
	openComposerSettings,
} from "../src/ui.ts";

const LONG_PRESET = "Careful answers with sources and a long preset name";
const LONG_MODEL =
	"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";

const SYSTEM_PROMPT = [
	"You are a careful assistant for the staff of a harbour office.",
	"Answer in short sentences, name the source of every number, and say so when you do not know something.",
	...Array.from(
		{ length: 12 },
		(_, i) =>
			`Rule ${i + 1}: the timetable of the ferries is valid for one season only.`,
	),
	"日本語で質問されたときは日本語で答え、地名は現地の表記を添えること。",
].join("\n");

const CHANGED_PROMPT = SYSTEM_PROMPT.replace(
	"in short sentences",
	"in at most three sentences",
).replace("地名は現地の表記を添える", "地名は英語の表記を添える");

function longNamesConfig(llmURL: string): Config {
	return {
		...e2eConfig(llmURL),
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: LONG_PRESET,
				settings: {
					provider: PROVIDER,
					model: LONG_MODEL,
					system: SYSTEM_PROMPT,
					tools: { web_fetch: {} },
					prefetchUrls: { onError: "continue" },
				},
			},
		],
	};
}

async function showDiffTooltip(page: Page, scope: Locator) {
	const button = scope.getByRole("button", {
		name: "View diff from the preset",
	});
	await expect(button).toBeVisible();
	await button.hover();
	await expect(page.locator("[data-slot=tooltip-content]")).toBeVisible();
}

scene(
	"settings-row",
	{
		checks: [
			"In the row under the text box, the names of the preset and of the model are cut off with an ellipsis, and (modified) is whole, in another color.",
			"The buttons of the row are whole, apart from each other and from the names, and Send is at the right end.",
			"The tooltip View diff from the preset is over its button.",
			"The same is true of the aside's composer.",
		],
		config: longNamesConfig,
		views: ["light-wide", "light-narrow", "dark-narrow"],
	},
	async (context) => {
		const { api, llm, page, shot } = context;
		const { conversationId, replyId } = await openReply(
			context,
			"The ferries leave in the morning.",
			{ title: "Ferries" },
		);
		// The aside takes the settings of the replies above it.
		const changed = await sendMessage(
			api,
			conversationId,
			replyId,
			"And in the evening?",
			{ params: { temperature: 0.3 } },
		);
		await waitForConversation(api, conversationId);
		llm.reply("No.");
		const aside = await sendAside(
			api,
			conversationId,
			postedMessage(changed, "assistant").id,
			"Fake reply",
			"Why?",
		);
		await waitForConversation(api, conversationId);
		await page.goto(`/c/${conversationId}`);
		await showDiffTooltip(page, composer(page));
		await shot("main", { around: [composer(page)], margin: 40 });

		const leaf = postedMessage(aside, "assistant").id;
		await page.goto(`/c/${conversationId}?aside=${leaf}`);
		await expect(asideAssistantMessages(page)).toContainText("No.");
		const form = asidePane(page).locator("form");
		await showDiffTooltip(page, form);
		await shot("aside", { around: [form], margin: 40 });
	},
);

scene(
	"preset-menu",
	{
		checks: [
			"The menu lists both presets, whole, each on one line, and is next to its button and within the screen.",
		],
		config: (llmURL) => {
			const config = longNamesConfig(llmURL);
			return {
				...config,
				presets: [
					...(config.presets ?? []),
					{
						id: "short",
						name: "Short",
						settings: { provider: PROVIDER, model: LONG_MODEL },
					},
				],
			};
		},
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		await composer(page)
			.getByRole("button", { name: "Preset", exact: true })
			.click();
		const menu = page.getByRole("menu");
		await expect(menu.getByRole("menuitem")).toHaveCount(2);
		await shot("", { around: [menu], margin: 160 });
	},
);

scene(
	"settings-row-short",
	{
		checks: [
			"In the row under the text box, the name of the preset is followed by a * in another color, and both names are cut off with an ellipsis.",
			"The buttons of the row (attach, the arrow of the preset, the differences, the settings, discard, Send) are whole and apart from each other and from the names.",
		],
		config: longNamesConfig,
		views: ["light-narrow", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		await dialog.getByRole("textbox", { name: "System prompt" }).fill("Short.");
		await dialog.getByRole("button", { name: "Apply" }).click();
		const form = composer(page);
		await expect(
			form.getByRole("button", { name: "Discard settings changes" }),
		).toBeVisible();
		for (const width of [390, 320]) {
			await page.setViewportSize({ width, height: 844 });
			await shot(`${width}px`, { around: [form], margin: 20, zoom: true });
		}
	},
);

scene(
	"settings-dialog",
	{
		checks: [
			"The dialog's title and buttons stay in place while its fields scroll between them, and no field shows through them.",
			"The fields are within the dialog's width, aligned, with the options of the tools under the tool they belong to.",
			"The model field has the height, border and arrow of the provider field.",
			"In the low window the list of models is within the window, with its search box, its headings and rows, the current model being marked.",
		],
		config: longNamesConfig,
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async ({ llm, page, shot, view }) => {
		llm.models = [
			LONG_MODEL,
			...Array.from({ length: 30 }, (_, i) => `vendor/model-${i + 1}`),
			"other/model-a",
		];
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const model = modelField(dialog);
		await expect(model).toHaveText(LONG_MODEL);
		await expect(dialog.getByText("Pick from the list")).toBeVisible();
		await dialog.getByText("Max steps", { exact: true }).hover();
		await shot("scrolled", { around: [dialog] });

		await model.scrollIntoViewIfNeeded();
		await shot("fields", {
			around: [dialog.getByRole("combobox", { name: "Provider" }), model],
			margin: 24,
			zoom: true,
		});
		const width = view.endsWith("wide") ? 1280 : 390;
		await page.setViewportSize({ width, height: 480 });
		await model.click();
		await expect(modelSearch(page)).toBeVisible();
		await shot("low-window");
	},
);

scene(
	"settings-discard",
	{
		checks: [
			"A question titled Discard unsaved changes? is over the settings dialog, in the middle of the window, and nothing of the dialog shows through it.",
			"The question stands out from the settings dialog behind it, which is darker than the question or set apart by its border, and the page behind both is darker still.",
			"Its text, about the generation settings, and its buttons are whole and within it, with even space; Discard changes is red. On the narrow screen the buttons are one above the other.",
			"After Keep editing the settings dialog is as bright as before, with the text typed and the focus ring on its field.",
		],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const prompt = dialog.getByLabel("System prompt");
		await prompt.fill("Answer briefly, in English.");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		const keep = page.getByRole("button", { name: "Keep editing" });
		await expect(keep).toBeVisible();
		await shot("asked");
		await keep.click();
		await expect(prompt).toBeFocused();
		await shot("kept");
	},
);

scene(
	"settings-without-model",
	{
		checks: [
			"With the model just cleared, no field is red, there is no error text, and Apply is not dimmed.",
			"After Apply, the model field has a red border with Required in red under it, and Fix the highlighted fields first. is in red beside the buttons, or under them on the narrow screen.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		await modelField(dialog).click();
		await page.getByRole("option", { name: "Clear the model" }).click();
		await expect(modelField(dialog)).not.toHaveText("fake-model");
		await shot("cleared", { around: [dialog] });
		await dialog.getByRole("button", { name: "Apply" }).click();
		await expect(dialog.getByText("Required")).toBeVisible();
		await shot("applied", { around: [dialog] });
	},
);

scene(
	"preset-diff",
	{
		checks: [
			"The table has a row for the temperature and one for prefetchUrls, which is unset for the next message, under the headings Preset and Next message.",
			"In the system prompt only the changed lines are shown, the removed and the added ones in red and green with the changed words stronger, and the unchanged lines between them can be expanded.",
			"Long lines and values wrap within the dialog, also on the narrow screen.",
		],
		config: longNamesConfig,
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async (context) => {
		const { api, page, shot } = context;
		const { conversationId, replyId } = await openReply(context, "Hello.");
		await sendMessage(api, conversationId, replyId, "Go on", {
			system: CHANGED_PROMPT,
			params: { temperature: 0.3 },
			prefetchUrls: null,
		});
		await waitForConversation(api, conversationId);
		await page.reload();
		await composer(page)
			.getByRole("button", { name: "View diff from the preset" })
			.click();
		const dialog = page.getByRole("dialog", { name: /^Changes from preset/ });
		await expect(
			dialog.getByRole("region", { name: "System prompt differences" }),
		).toBeVisible();
		await shot("", { around: [dialog] });
	},
);
