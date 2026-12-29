import type { Config } from "@caw/shared";
import type { Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	apiClient,
	createConversation,
	createProject,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { ChildServer } from "../src/child-server.ts";
import { expect } from "../src/fixtures.ts";
import { generationTab, scene, scrollToRight } from "../src/scene.ts";
import {
	DEFAULT_PRESET_ID,
	e2eConfig,
	MODEL,
	PROVIDER,
} from "../src/server.ts";
import {
	assistantMessages,
	openGenerationDetails,
	openGenerationsPanel,
} from "../src/ui.ts";

const LONG_PRESET = "Careful answers with sources and a long preset name";
const LONG_MODEL =
	"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";
const LONG_PATH = `/timetables/${"season-2026-12-".repeat(8)}ferries.html`;

const RULES = Array.from(
	{ length: 10 },
	(_, i) =>
		`規則 ${i + 1}: フェリーの時刻表は季節ごとに変わるので、必ず発行日を確かめること。`,
);

const SYSTEM_PROMPT = [
	"You are a careful assistant for the staff of a harbour office. Answer in short sentences, name the source of every number, and say so when you do not know something.",
	...RULES,
	"日本語で質問されたときは日本語で答え、地名は現地の表記を添えること。",
].join("\n");

const CHANGED_PROMPT = SYSTEM_PROMPT.replace(
	"in short sentences",
	"in at most three sentences",
)
	.replace("規則 2: フェリーの時刻表は季節ごとに", "規則 2: 船の時刻表は毎月")
	.replace("地名は現地の表記を添える", "地名は英語の表記を添える");

const LONG_ERROR =
	"This model's maximum context length is 131072 tokens. However, your messages resulted in 214530 tokens (213018 in the messages, 1512 in the functions). Please reduce the length of the messages or functions. Request ID: req_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function longConfig(llmURL: string): Config {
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
					params: { temperature: 0.7 },
					tools: { web_fetch: {} },
				},
			},
		],
	};
}

function generationIdOf(
	posted: Awaited<ReturnType<typeof sendMessage>>,
): string {
	if (posted.generation === null) throw new Error("No generation");
	return posted.generation.id;
}

async function openPanel(page: Page, conversationId: string) {
	await page.goto(`/c/${conversationId}`);
	const details = await openGenerationDetails(
		page,
		assistantMessages(page).last(),
	);
	await expect(details.getByRole("button", { name: /^Copy / })).toBeVisible();
	return details;
}

scene(
	"details",
	{
		checks: [
			"The labels and the values of the fields are aligned in two columns, and long values wrap within the panel or the page.",
			"The long error message wraps, also in the Attempts table, where it is whole with the table scrolled to its end, and it can be told that it is an error.",
			"The tables' columns are aligned with their headings, with a line between the rows; the row of a failed attempt has its status and error.",
			"A table wider than the panel is cut at the panel's edge, not over it, and scrolled to its end it shows the tools with their durations whole.",
			"The long system prompt and the long URL in the message wrap within their frames in Steps.",
			"What can be expanded has an arrow, and the expanded JSON is in a box of its own within the panel.",
			"All text is readable against what is behind it, in both color schemes.",
		],
		config: longConfig,
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async ({ api, llm, page, shot, site }) => {
		llm.usage = () => ({ prompt_tokens: 2345, completion_tokens: 67 });
		site.page(LONG_PATH, "The ferries leave at seven.", "text/plain");
		const project = await createProject(api, "Ferries of the northern coast");
		await parseResponse(
			api.api.projects[":id"].$patch({
				param: { id: project.id },
				json: { instructions: RULES.join("\n") },
			}),
		);
		const { id } = await createConversation(api, {
			title: "Ferries",
			projectId: project.id,
		});
		const url = site.url(LONG_PATH);
		llm.replyToolCalls([
			{ name: "web_fetch", arguments: { url } },
			{ name: "web_fetch", arguments: { url: site.url("/missing") } },
		]);
		llm.replyError(400, LONG_ERROR);
		const posted = await sendMessage(
			api,
			id,
			null,
			`When do the ferries leave? See ${url} for the timetable.`,
			{ extraBody: { service_tier: "flex", metadata: { office: "harbour" } } },
		);
		await waitForConversation(api, id);

		const details = await openPanel(page, id);
		await shot("panel", { of: generationTab(details) });
		const steps = details.getByRole("table", { name: "Steps" });
		await steps
			.getByRole("list", { name: "Tools of step 1" })
			.scrollIntoViewIfNeeded();
		await scrollToRight(steps);
		await shot("panel-steps-table", { around: [details] });
		const attempts = details.getByRole("table", { name: "Attempts" });
		await attempts.scrollIntoViewIfNeeded();
		await scrollToRight(attempts);
		await shot("panel-attempts-table", { around: [details] });
		await details.getByRole("tab", { name: "Steps" }).click();
		await expect(details.getByRole("list", { name: "Input" })).toBeVisible();
		await details.getByRole("combobox", { name: "Step" }).click();
		await page.getByRole("option", { name: /^Step 1 / }).click();
		await expect(details.getByRole("list", { name: "Input" })).toContainText(
			"See http",
		);
		await shot("panel-input", { of: generationTab(details) });

		await page.goto(`/generations/${generationIdOf(posted)}`);
		const main = page.locator("main");
		await main.getByRole("button", { name: "Error details" }).click();
		await main.getByRole("button", { name: /^Snapshot JSON/ }).hover();
		await shot("page", { of: main.locator("> *").first() });
	},
);

scene(
	"details-over-conversation",
	{
		checks: [
			"Beside the open details, the text of the conversation behind it is sharp and can be read, only dimmed.",
			"The details stand out from the dimmed conversation.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async ({ api, llm, page, shot }) => {
		llm.reply(
			"The first ferry leaves at seven in the morning, and the last one comes back before the wind rises in the afternoon.",
		);
		const { id } = await createConversation(api, { title: "Ferries" });
		await sendMessage(api, id, null, "When do the ferries leave?");
		await waitForConversation(api, id);
		await page.goto(`/c/${id}`);
		const details = await openGenerationDetails(
			page,
			assistantMessages(page).first(),
		);
		await expect(details.getByRole("tab", { name: "Steps" })).toBeVisible();
		await shot("");
	},
);

scene(
	"list",
	{
		checks: [
			"Every row is one line high; the long titles, models and outputs are cut off with an ellipsis, before the next column.",
			"The columns are aligned with their headings.",
			"The columns are, from wide to narrow: on the large screen all with Attempts, in the wide list all but Attempts, in the medium one Started, Status, Purpose, Model, Conversation and Duration, and on the phone Started, Status and Conversation.",
			"Every table shows its last column whole, within the page.",
			"The provider's name in parentheses is whole beside a long model name, and of each output there is enough to tell what it is about.",
			"On the large screen the texts are cut off later than in the wide list, and no column is so wide that its short texts seem lost.",
			"On the phone the filters above the table are whole.",
			"The statuses are on one line and told apart by their colors: Running in gray, Complete in the color of the text, Failed in red and Aborted in the color of warnings.",
		],
		config: longConfig,
		views: ["light-wide", "dark-wide", "light-narrow"],
	},
	async ({ api, llm, page, shot, view }) => {
		llm.usage = () => ({ prompt_tokens: 1_234_567, completion_tokens: 98_765 });
		const longTitle =
			"How do the ferries between Dar es Salaam and Zanzibar run in the rainy season, and what do they cost?";
		llm.title(longTitle);
		llm.reply(
			"The ferries leave at seven in the morning and at four in the afternoon.\n\n- In the rainy season the afternoon ferry often does not run.\n- `Fares` are paid at the harbour.",
		);
		const first = await createConversation(api);
		await sendMessage(api, first.id, null, "Question");
		await waitForConversation(api, first.id, (c) => c.title !== null);

		const tides = await createConversation(api, { title: "Tides" });
		llm.reply("潮の満ち引きは月と太陽の引力で起きます。".repeat(6));
		await sendMessage(api, tides.id, null, "Question", { model: MODEL });
		await waitForConversation(api, tides.id);
		const failed = await createConversation(api, { title: "Failed" });
		llm.replyError(400, LONG_ERROR);
		await sendMessage(api, failed.id, null, "Question", { model: MODEL });
		await waitForConversation(api, failed.id);

		const fares = await createConversation(api, { title: "Fares" });
		const aborted = llm.replyStream();
		const posted = await sendMessage(api, fares.id, null, "Question");
		await aborted.send("The fares are");
		await api.api.generations[":id"].abort.$post({
			param: { id: generationIdOf(posted) },
		});
		await waitForConversation(api, fares.id);
		const winds = await createConversation(api, { title: "Winds" });
		const running = llm.replyStream();
		await sendMessage(api, winds.id, null, "Question");
		await running.send("The winds are");

		await page.goto("/generations");
		const table = page.getByRole("table", { name: "Generations" });
		await expect(table.locator("tbody").getByRole("row")).toHaveCount(6);
		await shot();
		if (view === "light-wide") {
			await page.setViewportSize({ width: 1000, height: 600 });
			await expect(
				table.getByRole("columnheader", { name: "Output" }),
			).toBeHidden();
			await shot("medium");
			await page.setViewportSize({ width: 1920, height: 600 });
			await expect(
				table.getByRole("columnheader", { name: "Attempts" }),
			).toBeVisible();
			await shot("large");
		}
	},
);

scene(
	"conversation-list",
	{
		checks: [
			"The panel is at the right of the dimmed conversation on the wide screen, which can be read beside it, and fills the narrow one.",
			"Open in page is under the title and its description, clear of the table and of the close button.",
			"The columns are Started, Status, Model and Duration on the wide screen, and Started and Status on the narrow one, aligned with their headings and within the panel.",
			"Every row is one line high; the long model name is cut off with an ellipsis, the provider's name in parentheses beside it is whole, and neither looks like a button.",
			"The statuses are told apart by their colors: Running in gray, Complete in the color of the text, Failed in red and Aborted in the color of warnings.",
			"In the details, Back to the list and Open in page are beside each other, whole and alike in size, under the generation's ID.",
			"All text is readable against what is behind it, in both color schemes.",
		],
		config: longConfig,
	},
	async ({ api, llm, page, shot }) => {
		const { id } = await createConversation(api);
		llm.title("Ferries in the rainy season");
		llm.reply("The ferries leave at seven in the morning.");
		await sendMessage(api, id, null, "When do the ferries leave?");
		await waitForConversation(api, id, (c) => c.title !== null);
		llm.replyError(400, LONG_ERROR);
		await sendMessage(api, id, null, "And in summer?", { model: MODEL });
		await waitForConversation(api, id);
		const aborted = llm.replyStream();
		const posted = await sendMessage(api, id, null, "What do they cost?");
		await aborted.send("The fares are");
		await api.api.generations[":id"].abort.$post({
			param: { id: generationIdOf(posted) },
		});
		await waitForConversation(api, id);
		const running = llm.replyStream();
		await sendMessage(api, id, null, "How strong are the winds?", {
			model: MODEL,
		});
		await running.send("The winds are");

		await page.goto(`/c/${id}`);
		await expect(assistantMessages(page)).toContainText("The winds are");
		const panel = await openGenerationsPanel(page);
		const rows = panel.locator("tbody").getByRole("row");
		await expect(rows).toHaveCount(5);
		await shot();
		await rows.last().click();
		const details = page.getByRole("dialog", { name: "Generation details" });
		await expect(details.getByRole("tab", { name: "Steps" })).toBeVisible();
		await shot("details");
	},
);

scene(
	"filters",
	{
		checks: [
			"The filters in effect are fully rounded chips with a thin border, each with its kind in muted text, the value in a stronger one and a round remove button.",
			"The chips are of one height and apart from each other, and wrap to more lines on the narrow screen.",
			"The long title is cut off with an ellipsis before its remove button.",
			"The tooltip names the button under the pointer and does not cover it.",
		],
	},
	async ({ api, page, shot }) => {
		const { id } = await createConversation(api, {
			title:
				"How do the ferries run in the rainy season, and what do they cost?",
		});
		await sendMessage(api, id, null, "Question");
		await waitForConversation(api, id);
		await page.goto(
			`/generations?conversationId=${id}&provider=${PROVIDER}&model=${MODEL}`,
		);
		const filters = page.getByRole("list", { name: "Filters" });
		await expect(filters.getByRole("listitem")).toHaveCount(3);
		await expect(filters).toContainText("How do the ferries");
		await shot("", { around: [filters], margin: 80 });
		await filters
			.getByRole("button", { name: "Remove the model filter" })
			.hover();
		const tooltip = page.locator("[data-slot=tooltip-content]");
		await expect(tooltip).toBeVisible();
		await shot("tooltip", { around: [filters, tooltip], zoom: true });
	},
);

scene(
	"diff",
	{
		checks: [
			"In the overview, Modified and the button View diff are beside or under the preset's name, whole and apart from each other.",
			"The settings' table has a row per changed setting with the removed value in red and the added one in green; long values wrap within their cells and the table does not stick out.",
			"In the system prompt only the words that changed, also those in Japanese, are in the stronger red and green, and the rest of their lines in the lighter one.",
			"Unchanged lines are folded into a line telling how many there are, and look like the other unchanged lines once expanded.",
			"Long lines wrap within the frame, clear of the - and + signs.",
			"The red and the green are told apart from each other and from the background, in both color schemes.",
		],
		config: longConfig,
	},
	async ({ api, page, shot }) => {
		const { id } = await createConversation(api, { title: "Ferries" });
		await sendMessage(api, id, null, "Question", {
			model: `${LONG_MODEL}-with-vision`,
			system: CHANGED_PROMPT,
			params: { temperature: 0.2, maxOutputTokens: 4096 },
			tools: { web_fetch: { maxChars: 4000 } },
			extraBody: { metadata: { office: "harbour", desk: "timetables-2026" } },
		});
		await waitForConversation(api, id);
		const details = await openPanel(page, id);
		const button = details.getByRole("button", { name: "View diff" });
		await shot("preset", {
			around: [
				details.getByText("Purpose", { exact: true }),
				button.locator("xpath=ancestor::dl[1]"),
			],
		});
		await button.click();
		const prompt = details.getByRole("region", {
			name: "System prompt differences",
		});
		await expect(prompt).toBeVisible();
		await shot("folded", { of: generationTab(details) });
		await prompt.getByRole("button", { name: /lines unchanged$/ }).click();
		await expect(prompt.getByText(/^規則 5/)).toBeVisible();
		await shot("expanded", { of: prompt });
	},
);

scene(
	"refetch-failed",
	{
		checks: [
			"In the diff, the error of the presets is above Compare with and the one of the previous reply is under it, each on lines of its own in a red readable on the background.",
			"In the diff, the note, the settings' table and the system prompt are still shown under the errors.",
			"In the step and in its raw data, the error is above the content, clear of it and of the heading or the tabs above.",
		],
		config: longConfig,
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createConversation(api, { title: "Ferries" });
		const first = await sendMessage(api, id, null, "Question");
		await waitForConversation(api, id);
		await sendMessage(
			api,
			id,
			postedMessage(first, "assistant").id,
			"Another question",
			{ model: `${LONG_MODEL}-with-vision`, system: CHANGED_PROMPT },
		);
		await waitForConversation(api, id);
		await page.goto(`/c/${id}`);
		const details = await openGenerationDetails(
			page,
			assistantMessages(page).last(),
		);
		const openTab = (name: string) =>
			details.getByRole("tab", { name, exact: true }).click();
		const table = details.getByRole("table", { name: "Settings differences" });
		const input = details.getByRole("list", { name: "Input" });
		const requestBody = details.getByRole("region", { name: "Request body" });

		await openTab("Diff");
		await details.getByRole("combobox", { name: "Compare with" }).click();
		await page.getByRole("option", { name: "Previous reply" }).click();
		await expect(table).toBeVisible();
		await openTab("Steps");
		await expect(input).toBeVisible();
		await openTab("Raw data");
		await expect(requestBody).toBeVisible();

		// Opened again, a tab fetches the generation's data again.
		await page.route(/\/api\/(presets$|generations\/)/, (route) =>
			route.fulfill({
				status: 400,
				json: { error: { code: "bad_request", message: "Disk I/O error" } },
			}),
		);
		await openTab("Step");
		await expect(details.getByText(/^Could not load the input/)).toBeVisible();
		await expect(input).toBeVisible();
		await shot("input", { of: generationTab(details) });
		await openTab("Raw data");
		await expect(
			details.getByText(/^Could not load the raw data/),
		).toBeVisible();
		await expect(requestBody).toBeVisible();
		await shot("raw-data", { of: generationTab(details) });
		await openTab("Diff");
		// The presets are fetched again only when the configuration changes.
		await api.api.config.app.$patch({
			json: { ui: { submitKey: "enter" } },
		});
		await expect(
			details.getByText(/^Could not load the presets/),
		).toBeVisible();
		await expect(
			details.getByText(/^Could not load the previous reply/),
		).toBeVisible();
		await expect(table).toBeVisible();
		await shot("diff", { of: generationTab(details) });
	},
);

scene(
	"interrupted",
	{
		checks: [
			"The status is Failed in red, and the error tells that the server stopped while the reply was being written.",
			"Both tables have the finished call and the interrupted one, whose duration is running and whose missing values are shown as - rather than as wrong values.",
			"The reply in the conversation shows the text written so far and tells that it was interrupted.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ llm, page, shot, site }) => {
		// A server of its own, which can crash.
		const child = await ChildServer.start(e2eConfig(llm.url));
		try {
			const api = apiClient(child.url);
			site.page("/ferries", "The ferries leave at seven.", "text/plain");
			const { id } = await createConversation(api, { title: "Ferries" });
			llm.replyToolCalls([
				{ name: "web_fetch", arguments: { url: site.url("/ferries") } },
			]);
			const stream = llm.replyStream();
			const posted = await sendMessage(api, id, null, "When?", {
				tools: { web_fetch: {} },
			});
			const generationId = generationIdOf(posted);
			await stream.send("The ferries leave at seven in the");
			await expect
				.poll(async () => {
					const raw = await api.api.generations[":id"].calls[":call"].raw.$get({
						param: { id: generationId, call: "1" },
					});
					return raw.text();
				})
				.toContain("at seven in the");
			await child.stop("SIGKILL");
			await child.start();

			await page.goto(`${child.url}/c/${id}`);
			const reply = assistantMessages(page).first();
			await expect(reply.getByText(/^The ferries leave/)).toBeVisible();
			await shot("reply", { of: reply });
			const details = await openGenerationDetails(page, reply);
			await expect(
				details.getByRole("table", { name: "Attempts" }),
			).toBeVisible();
			await shot("details", { of: generationTab(details) });
		} finally {
			await child.close();
		}
	},
);
