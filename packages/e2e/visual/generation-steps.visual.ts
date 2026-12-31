import type { Config, JsonObject } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	createConversation,
	importConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { addOpenAi, OPENAI_SETTINGS } from "../src/openai-site.ts";
import { generationTab, scene, scrollToRight } from "../src/scene.ts";
import { DEFAULT_PRESET_ID, MODEL, PROVIDER } from "../src/server.ts";
import { assistantMessages, openGenerationDetails } from "../src/ui.ts";

const OTHER_PROVIDER = "other";

const PARAGRAPH =
	"The ferries leave the harbour in the morning and come back before the wind rises in the afternoon, which is when the crossing gets rough.";

// Two providers, so that the reasoning of one is not sent to the other.
function toolsConfig(llmURL: string): Config {
	const provider = { type: "openai-compatible" as const, baseURL: llmURL };
	return {
		providers: { [PROVIDER]: provider, [OTHER_PROVIDER]: provider },
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: "Fake",
				settings: {
					provider: PROVIDER,
					model: MODEL,
					system:
						"You are a careful assistant for the staff of a harbour office.\nAnswer in short sentences.",
					tools: { web_fetch: {} },
				},
			},
		],
		defaultPresetId: DEFAULT_PRESET_ID,
	};
}

function articleHtml(title: string): string {
	return `<!doctype html><html><head><title>${title}</title></head><body><article><h1>${title}</h1>${`<p>${PARAGRAPH}</p>`.repeat(6)}</article></body></html>`;
}

async function openSteps(page: Page): Promise<Locator> {
	const details = await openGenerationDetails(
		page,
		assistantMessages(page).last(),
	);
	await details.getByRole("tab", { name: "Steps" }).click();
	return details;
}

async function chooseStep(page: Page, details: Locator, name: RegExp) {
	await details.getByRole("combobox", { name: "Step" }).click();
	await page.getByRole("option", { name }).click();
}

// Waits for the input and the output with their token counts.
async function stepShown(scope: Locator): Promise<void> {
	for (const heading of ["Input", "Output"]) {
		await expect(scope.getByRole("list", { name: heading })).toBeVisible();
		await expect(
			scope
				.getByRole("heading", { name: heading, exact: true, level: 3 })
				.locator("xpath=following-sibling::p[1]"),
		).toContainText("token");
	}
}

scene(
	"input",
	{
		checks: [
			"The parts of the system prompt are apart, each under where it comes from: the settings, the project's name, its instructions, its documents and the instructions on citations.",
			"Each tool has its name in a fixed-width font, its description and its input schema folded.",
			"The messages are in frames of their own under User and Assistant, in the order they were sent.",
			"What was not sent is in a dashed frame called Not sent with what it is, and looks fainter than the sent text once opened.",
			"A tool call and its result are one row with the tool, a summary and the status, all within its border.",
			"In the title generation, the request for a title is in a dashed frame called Added by the app.",
		],
		config: toolsConfig,
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async ({ api, llm, page, shot, site }) => {
		llm.usage = () => ({ prompt_tokens: 1834, completion_tokens: 92 });
		site.page("/ferries", articleHtml("The ferries of the northern coast"));
		const project = await parseResponse(
			api.api.projects.$post({
				json: {
					name: "Ferries",
					instructions: "Give every time as local time, with the time zone.",
				},
			}),
		);
		for (const name of [
			"timetable-2026-12.md",
			"interview-transcripts-with-the-harbour-master-final-version.md",
		]) {
			await parseResponse(
				api.api.projects[":id"].documents.$post({
					param: { id: project.id },
					json: { name, text: `# ${name}\n\n${PARAGRAPH}` },
				}),
			);
		}
		const { id } = await createConversation(api, { projectId: project.id });
		llm.replyToolCalls(
			[{ name: "web_fetch", arguments: { url: site.url("/ferries") } }],
			{ reasoning: "The timetable may have changed, so I look at the page." },
		);
		llm.reply("The first ferry leaves at seven.");
		llm.title("Ferry times");
		const first = await sendMessage(
			api,
			id,
			null,
			"When does the first ferry leave?",
			{ provider: OTHER_PROVIDER },
		);
		await waitForConversation(api, id, (c) => c.title !== null);
		llm.replyToolCalls([
			{ name: "search_project_documents", arguments: { query: "ferries" } },
		]);
		llm.reply("They come back before the wind rises.");
		await sendMessage(
			api,
			id,
			postedMessage(first, "assistant").id,
			"And when do they come back?",
			{ provider: PROVIDER },
		);
		await waitForConversation(api, id);

		await page.goto(`/c/${id}`);
		const details = await openSteps(page);
		await chooseStep(page, details, /^Step 1 /);
		await stepShown(details);
		await details.getByRole("button", { name: /^Not sent: / }).click();
		await expect(details.getByText("The timetable may")).toBeVisible();
		await shot("reply", { of: generationTab(details) });

		await page.goto("/generations?purpose=title");
		await page
			.getByRole("table", { name: "Generations" })
			.locator("tbody")
			.getByRole("link")
			.click();
		const main = page.locator("main");
		await main.getByRole("tab", { name: "Steps" }).click();
		await stepShown(main);
		await expect(
			main.getByRole("region", { name: "Added by the app" }),
		).toBeVisible();
		await shot("title", { of: generationTab(main) });
	},
);

// A provider that has web_search. The fake LLM does not answer its requests, so
// the reply fails, but what it was given is recorded.
function webSearchConfig(llmURL: string): Config {
	return {
		providers: {
			openai: {
				type: "openai",
				baseURL: llmURL,
				apiKey: { command: ["/bin/echo", "key"] },
			},
		},
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: "Search",
				settings: {
					provider: "openai",
					model: MODEL,
					tools: {
						web_fetch: {},
						web_search: { country: "JP", timezone: "Asia/Tokyo" },
					},
				},
			},
		],
		defaultPresetId: DEFAULT_PRESET_ID,
	};
}

scene(
	"hosted-tool",
	{
		checks: [
			"web_fetch has its input schema folded; web_search has none, and tells in muted text that the provider runs it.",
			"The options of web_search are shown as JSON in a frame of their own, within the frame of the tools.",
		],
		config: webSearchConfig,
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createConversation(api, { title: "Ferries" });
		await sendMessage(api, id, null, "When do the ferries leave?");
		await waitForConversation(api, id);
		await page.goto(`/c/${id}`);
		const details = await openSteps(page);
		await expect(
			details.getByRole("region", { name: "Options of web_search" }),
		).toBeVisible();
		await shot("", { of: generationTab(details) });
	},
);

scene(
	"compacted",
	{
		checks: [
			"What was compacted is under dashed frames called Not sent (compacted), and what was not sent for another reason under one called only Not sent.",
			"The text in an opened frame looks fainter than the sent text.",
			"Compacted history is a heading with a muted line telling that it is encrypted, without a token count.",
			"The heading of the input tells how many tokens are not broken down, and no text is cut off.",
		],
	},
	async ({ api, llm, page, shot, site }) => {
		const answer = await addOpenAi(api, site);
		answer({ text: PARAGRAPH });
		const { id } = await createConversation(api, { title: "Ferries" });
		const ask = async (
			parentId: string | null,
			text: string,
			patch: JsonObject,
		) => {
			const posted = await sendMessage(api, id, parentId, text, patch);
			await waitForConversation(api, id);
			return postedMessage(posted, "assistant").id;
		};
		const first = await ask(
			null,
			"When do the ferries leave?",
			OPENAI_SETTINGS,
		);
		answer({ text: "Let me see." }, "compaction", {
			text: "They come back before the wind rises.",
		});
		const second = await ask(
			first,
			"And when do they come back?",
			OPENAI_SETTINGS,
		);
		site.page("/ferries", articleHtml("The ferries of the northern coast"));
		llm.replyToolCalls(
			[{ name: "web_fetch", arguments: { url: site.url("/ferries") } }],
			{ reasoning: "The timetable may have changed, so I look at the page." },
		);
		llm.reply("There is no change on Sundays.");
		const third = await ask(second, "On Sundays too?", {
			provider: PROVIDER,
			model: MODEL,
			tools: { web_fetch: {} },
		});
		answer({ text: "Yes, " }, "compaction", { text: "every day." });
		await ask(third, "So they leave every day?", OPENAI_SETTINGS);

		await page.goto(`/c/${id}`);
		const details = await openSteps(page);
		await stepShown(details);
		await details
			.getByRole("button", { name: /^Not sent \(compacted\): / })
			.nth(1)
			.click();
		await expect(details.getByText(PARAGRAPH)).toBeVisible();
		await shot("", { of: generationTab(details) });
	},
);

scene(
	"later-step",
	{
		checks: [
			"The dropdown of the steps and the tabs Step and Raw data are whole, on lines of their own, and the open list of steps shows each step's number and finish reason.",
			"What is the same as in the previous step is folded into one dashed line each for the system, the tools and the messages, so that what was added is the first thing in full.",
			"What was added is under Assistant (continued), and what a fold holds can be told apart from what follows once it is opened.",
			"The token counts are fainter than the headings beside them and do not touch them; what was cached is marked.",
			"In the rows of the tool calls the long URLs are cut off with an ellipsis, and the tokens and the status are whole within the border, on a second line under the title in the narrow panel.",
		],
		config: toolsConfig,
	},
	async ({ api, llm, page, shot, site, view }) => {
		// About a token for four characters, those of the previous call cached.
		let sent = 0;
		llm.usage = ({ body }) => {
			const cached = sent;
			sent = Math.round(JSON.stringify(body).length / 4);
			return {
				prompt_tokens: sent,
				completion_tokens: 143,
				prompt_tokens_details: { cached_tokens: cached },
				completion_tokens_details: {
					// The last step answers without reasoning.
					reasoning_tokens: llm.requestsOf("reply").length < 4 ? 28 : 0,
				},
			};
		};
		const { conversationId, messageIds } = await importConversation(api, {
			title: "Ferries",
			messages: Array.from({ length: 10 }, (_, i) => ({
				key: `m${i}`,
				role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
				content:
					i % 2 === 0
						? `Question ${i / 2 + 1}: when do the ferries leave?`
						: `${PARAGRAPH}\n\n${PARAGRAPH}`,
			})),
		});
		const paths = Array.from(
			{ length: 6 },
			(_, i) => `/timetables/season-2026-12-of-the-northern-coast/page-${i}`,
		);
		for (const [i, path] of paths.entries()) {
			site.page(path, articleHtml(`Timetable ${i + 1} of the northern coast`));
		}
		const fetchCalls = (indexes: number[]) =>
			indexes.map((i) => ({
				name: "web_fetch",
				arguments: { url: site.url(paths[i] ?? "/missing") },
			}));
		llm.replyToolCalls(fetchCalls([0, 1]), { reasoning: "I start here." });
		llm.replyToolCalls(fetchCalls([2, 3]), { reasoning: "Two more pages." });
		llm.replyToolCalls(fetchCalls([4, 5, 6]), {
			reasoning: "The last pages tell about the holidays.",
		});
		llm.reply("The ferries do not run on holidays.");
		await sendMessage(
			api,
			conversationId,
			messageIds.m9 ?? null,
			"Do they run on holidays?",
		);
		await waitForConversation(api, conversationId);

		await page.goto(`/c/${conversationId}`);
		const details = await openSteps(page);
		await stepShown(details);
		await shot("folded", { of: generationTab(details) });
		await details.getByRole("combobox", { name: "Step" }).click();
		await expect(page.getByRole("option")).toHaveCount(4);
		await shot("steps", { around: [page.getByRole("listbox")], margin: 160 });
		await page.getByRole("option", { name: /^Step 3 / }).click();
		await stepShown(details);
		await shot("tool-calls", { of: generationTab(details) });
		if (view.startsWith("light")) {
			await details.getByRole("button", { name: /^Same as step 2/ }).click();
			await expect(details.getByText("Question 5:")).toBeVisible();
			await shot("unfolded", { of: generationTab(details) });
		}
	},
);

scene(
	"retries",
	{
		checks: [
			"Each attempt has a heading Attempt n of 3 with the number of its chunks, above its own chunks, and the headings are told apart from the chunks' numbers and times.",
			"The failed attempts have the provider's error in full, and the last one the chunks of the reply.",
			"Each chunk is in a box of its own, its long lines wrapping within the panel.",
			"In the overview the attempts' table has the status and the error of each failed attempt.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, llm, page, shot }) => {
		const { id } = await createConversation(api, { title: "Ferries" });
		llm.replyError(429, "Too many requests, try again in a second.");
		llm.replyError(503, "The model is overloaded. Please try again later.");
		llm.reply("The ferries leave at seven.");
		await sendMessage(api, id, null, "When do the ferries leave?");
		await page.goto(`/c/${id}`);
		const reply = assistantMessages(page).first();
		await expect(reply.getByText("The ferries leave at seven.")).toBeVisible({
			timeout: 15_000,
		});
		await expect(reply).toHaveAttribute("aria-busy", "false");
		const details = await openSteps(page);
		await details.getByRole("tab", { name: "Raw data" }).click();
		await expect(
			details.getByRole("heading", { name: /^Attempt 3 of 3/ }),
		).toBeVisible();
		await shot("raw-data", { of: generationTab(details) });
		await details.getByRole("tab", { name: "Overview" }).click();
		const attempts = details.getByRole("region", { name: "Attempts" });
		await expect(attempts).toBeVisible();
		await shot("attempts", { of: attempts });
		await scrollToRight(attempts.getByRole("table"));
		await shot("attempts-right-end", { of: attempts });
	},
);
