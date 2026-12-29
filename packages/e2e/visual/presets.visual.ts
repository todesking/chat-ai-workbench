import type { Config } from "@caw/shared";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { DEFAULT_PRESET_ID, e2eConfig, PROVIDER } from "../src/server.ts";

const PRESET = "Careful answers";

const SYSTEM_PROMPT = `# Careful answers

Answer in **short** sentences, and cite the _documents_ by name.

- Use \`web_fetch\` for the links in the question
- Give times as local time, see [the notes](https://example.com/notes/on/times)

## Tone

日本語の質問には日本語で答える。**結論**を先に書き、\`コード\`には説明を付ける。

\`\`\`json
{ "answer": "text", "sources": [] }
\`\`\`

1. Read the question twice
2. Say what is not known

> Never guess.
`;

function presetsConfig(llmURL: string): Config {
	const settings = { provider: PROVIDER, model: "fake-model" };
	return {
		...e2eConfig(llmURL),
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: PRESET,
				settings: {
					...settings,
					system: "Answer in short sentences.",
					tools: { web_fetch: {} },
					prefetchUrls: { onError: "continue" },
				},
			},
			{ id: "titles", name: "Short titles", settings },
		],
	};
}

scene(
	"defaults",
	{
		checks: [
			"The two selects are as wide as their columns, each with its label above and its hint under it, side by side on the wide screen and one above the other on the narrow one.",
			"The open list starts with Same model as the reply, which is marked, followed by the presets.",
		],
		views: ["light-wide", "dark-narrow"],
		config: presetsConfig,
	},
	async ({ page, shot }) => {
		await page.goto("/settings/presets");
		const title = page.getByRole("combobox", {
			name: "Title generation preset",
		});
		await expect(title).toHaveText("Same model as the reply");
		await shot("closed");
		await title.click();
		const list = page.getByRole("listbox");
		await expect(list).toBeVisible();
		await shot("open", { around: [list], margin: 80 });
	},
);

scene(
	"editor-errors",
	{
		checks: [
			"The fields fill their columns, line up in rows, and have their label above and their hint or error under them.",
			"Max output tokens, Extra body and maxChars have a red border and a red text under them; the other fields have neither.",
			"Stop sequences, Provider options and Extra body are in a monospaced font.",
		],
		views: ["light-wide", "dark-wide", "light-narrow"],
		config: presetsConfig,
	},
	async ({ page, shot }) => {
		await page.goto("/settings/presets");
		await page
			.getByRole("listitem", { name: PRESET })
			.getByRole("button", { name: "Edit" })
			.click();
		const dialog = page.getByRole("dialog", { name: `Edit ${PRESET}` });
		await dialog.getByLabel("maxChars").fill("many");
		await dialog.getByLabel("Max output tokens").fill("many");
		await dialog.getByLabel("Extra body").fill("{");
		await dialog.getByLabel("Stop sequences").fill('["END"]');
		await expect(dialog.getByText("Fix the highlighted fields")).toBeVisible();
		// High enough for the fields not to scroll within the dialog.
		const { width } = page.viewportSize() ?? { width: 1280 };
		await page.setViewportSize({ width, height: 3000 });
		await shot("", { of: dialog });
	},
);

scene(
	"editor-chatgpt",
	{
		checks: [
			"Under Parameters there are only Temperature, with Not sent to this provider under it, and Reasoning, which shows Medium with a warning in another color under it.",
			"Options of the provider has four selects (textVerbosity, reasoningSummary, reasoningContext and serviceTier), each with its label above and its description under it, in two columns on the wide screen and in one on the narrow one.",
			"Leave out old tool results above (tokens) and Compact history above (tokens) are fields between Max steps and the options of the provider, in this order, each with its description under it and as wide as Max steps.",
			"The description of Compact history above (tokens) goes on with a warning about a value below 20,000, in another color than the description, with the same color as the warning under Reasoning.",
			"A small gray badge, Provider-specific, is beside the name of web_search and beside Compact history above (tokens), level with the name or whole on the line under it, and beside no other tool or field.",
			"No text is cut off or runs into another field.",
			"In the image of the whole dialog, Provider options shows only the user option as JSON.",
			"In twice, Provider options has a red border and a red text naming textVerbosity under it.",
			"In kept, where the provider was changed with invalid JSON, a warning in another color is above the four selects, and Provider options has a red border and a red text under it.",
		],
		config: (llmURL) => {
			const config = e2eConfig(llmURL);
			return {
				...config,
				providers: { ...config.providers, plan: { type: "chatgpt" } },
				presets: [
					{
						id: DEFAULT_PRESET_ID,
						name: PRESET,
						settings: {
							provider: "plan",
							model: "gpt-x",
							params: { temperature: 0.7, reasoning: "medium" },
							elideToolResultsThreshold: 100_000,
							compactThreshold: 5000,
							providerOptions: {
								openai: { textVerbosity: "low", user: "me" },
							},
						},
					},
				],
			};
		},
	},
	async ({ page, shot }) => {
		// Listing them takes a sign-in.
		await page.route("**/api/providers/plan/models", (route) =>
			route.fulfill({
				json: {
					models: [
						{
							id: "gpt-x",
							displayName: "GPT X",
							manual: false,
							reasoningLevels: ["none", "low", "high"],
						},
					],
				},
			}),
		);
		await page.goto("/settings/presets");
		await page
			.getByRole("listitem", { name: PRESET })
			.getByRole("button", { name: "Edit" })
			.click();
		const dialog = page.getByRole("dialog", { name: `Edit ${PRESET}` });
		await expect(dialog.getByLabel("textVerbosity")).toHaveText("low");
		await expect(dialog.getByText("Not in the model's list")).toBeVisible();
		const { width } = page.viewportSize() ?? { width: 1280 };
		await page.setViewportSize({ width, height: 3400 });
		await shot("", { of: dialog });

		const json = dialog.getByLabel("Provider options");
		const around = [
			dialog.getByRole("group", { name: "Options of the provider" }),
			json,
		];
		await json.fill('{ "openai": { "textVerbosity": "high" } }');
		await expect(json).toHaveAttribute("aria-invalid", "true");
		await shot("twice", { around, margin: 40 });

		await json.fill("{");
		await dialog.getByLabel("Provider", { exact: true }).click();
		await page.getByRole("option", { name: PROVIDER }).click();
		await expect(dialog.getByText("the provider chosen before")).toBeVisible();
		await shot("kept", { around, margin: 40 });
	},
);

scene(
	"system-prompt",
	{
		checks: [
			"In every image but plain, headings, bullets and inline code of the System prompt are in colors of their own, readable on the background, and ordinary text has the color of the other fields' text.",
			"All of the text has the same size and weight, without bold or italic letters, and no letter is doubled, blurred or cut off but at the box's edges.",
			"In scrolled the box starts in the middle of the text, which stays within its border.",
			"In selected the selection covers whole words and lines exactly, and the text in it is readable and keeps its colors.",
			"In composing, 日本語 after Tone is in the ordinary color and underlined (the yellow behind it is the headless browser's own), as is the rest of its line without the underline, and the other lines keep their colors.",
			"In error the System prompt has a red border with a ring like that of Extra body, and its text keeps its colors.",
			"In disabled the text and the box are dimmed.",
			"In plain, where the highlighter did not load, the whole text is in the ordinary color, at the same places as in top.",
		],
		config: (llmURL) => {
			const config = presetsConfig(llmURL);
			const [first, ...others] = config.presets ?? [];
			if (first === undefined) throw new Error("No preset");
			return {
				...config,
				presets: [
					{ ...first, settings: { ...first.settings, system: SYSTEM_PROMPT } },
					...others,
				],
			};
		},
	},
	async ({ page, shot }) => {
		const dialog = page.getByRole("dialog", { name: `Edit ${PRESET}` });
		const prompt = dialog.getByLabel("System prompt");
		const open = async () => {
			await page.goto("/settings/presets");
			await page
				.getByRole("listitem", { name: PRESET })
				.getByRole("button", { name: "Edit" })
				.click();
			await expect(prompt).toBeVisible();
		};
		const layer = dialog.locator("[data-slot=textarea-layer]");
		const around = [prompt];
		const view = { around, margin: 32, zoom: true };
		await open();
		await expect(layer.locator("span").first()).toBeVisible();
		await shot("top", view);

		await prompt.evaluate((element) => {
			element.scrollTop = 130;
		});
		await shot("scrolled", view);

		await prompt.evaluate((element: HTMLTextAreaElement) => {
			element.focus();
			element.setSelectionRange(
				element.value.indexOf("short"),
				element.value.indexOf("- Give"),
			);
			element.scrollTop = 0;
		});
		await shot("selected", view);

		await prompt.evaluate((element: HTMLTextAreaElement) => {
			const end = element.value.indexOf("Tone") + "Tone".length;
			element.setSelectionRange(end, end);
		});
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Input.imeSetComposition", {
			text: "日本語",
			selectionStart: 3,
			selectionEnd: 3,
		});
		await expect(prompt).toHaveValue(/Tone日本語/);
		await shot("composing", view);
		await cdp.send("Input.insertText", { text: "" });

		// No text the user can enter is refused, so only its look is shown.
		await prompt.evaluate((element: HTMLTextAreaElement) => {
			element.blur();
			element.setAttribute("aria-invalid", "true");
		});
		await dialog.getByLabel("Extra body").fill("{");
		const { width, height } = page.viewportSize() ?? { width: 1280, height: 0 };
		await page.setViewportSize({ width, height: 3600 });
		await shot("error", { of: dialog });
		await page.setViewportSize({ width, height });
		await prompt.scrollIntoViewIfNeeded();

		await prompt.evaluate((element: HTMLTextAreaElement) => {
			element.removeAttribute("aria-invalid");
			element.disabled = true;
		});
		await shot("disabled", view);

		await page.route(/assets\/engine-javascript-/, (route) => route.abort());
		await open();
		await shot("plain", view);
	},
);

scene(
	"list",
	{
		checks: [
			"Default and Titles are small gray badges with rounded corners beside the presets' names, readable on their background and level with the names.",
			"The preset that is both has the two badges side by side, apart from each other; the last one has none.",
			"On the narrow screen the badges are whole, clear of the buttons.",
		],
		config: (llmURL) => {
			const config = presetsConfig(llmURL);
			const [first, ...others] = config.presets ?? [];
			if (first === undefined) throw new Error("No preset");
			return {
				...config,
				presets: [
					{ ...first, name: "Careful answers with sources" },
					...others,
				],
				titleGeneration: { presetId: DEFAULT_PRESET_ID },
			};
		},
	},
	async ({ page, shot }) => {
		await page.goto("/settings/presets");
		const list = page.getByRole("list", { name: "Presets" });
		await expect(list.getByText("Titles", { exact: true })).toBeVisible();
		await shot("", { around: [list] });
	},
);
