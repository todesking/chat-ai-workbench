import type { Config } from "@caw/shared";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { DEFAULT_PRESET_ID, e2eConfig, PROVIDER } from "../src/server.ts";

const PRESET = "Careful answers";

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
