import {
	type Config,
	citeMarker,
	type JsonObject,
	type PresetSettings,
} from "@caw/shared";
import type { Locator } from "@playwright/test";
import {
	createConversation,
	importConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { type SceneContext, scene } from "../src/scene.ts";
import { e2eConfig } from "../src/server.ts";
import {
	assistantMessages,
	openComposerSettings,
	openGenerationDetails,
} from "../src/ui.ts";

const LONG_TITLE =
	"Timetable of the ferries between Dar es Salaam, Zanzibar and Pemba for the rainy season of 2026";
const LONG_PATH = `/timetables/${"season-2026-12-".repeat(8)}ferries.html`;
const HOLIDAYS_PATH =
	"/news/2026/12/the-ferries-of-the-northern-coast-do-not-run-on-holidays";

function withSettings(settings: Partial<PresetSettings>) {
	return (llmURL: string): Config => {
		const config = e2eConfig(llmURL);
		return {
			...config,
			presets: config.presets.map((preset) => ({
				...preset,
				settings: { ...preset.settings, ...settings },
			})),
			tools: {
				kagi_search: { apiKey: { command: ["/bin/echo", "kagi-key"] } },
			},
		};
	};
}

const ARTICLE_TEXT =
	"The ferries leave the harbour in the morning and come back before the wind rises in the afternoon, which is when the crossing gets rough. ";

function articleHtml(title: string, content = ""): string {
	return `<!doctype html><html><head><title>${title}</title></head><body><article><h1>${title}</h1><p>${ARTICLE_TEXT.repeat(3)}</p>${content}<p>${ARTICLE_TEXT.repeat(4)}</p></article></body></html>`;
}

function fetchCall(url: string) {
	return { name: "web_fetch", arguments: { url } };
}

// The closed group of a reply's reasoning and tool calls.
function activityGroup(reply: Locator): Locator {
	return reply.getByRole("button", { expanded: false }).first();
}

// Sends `question` in a new conversation, whose reply is queued before, and
// opens the finished reply.
async function openAnswered(
	{ api, page }: SceneContext,
	question: string,
): Promise<Locator> {
	const { id } = await createConversation(api, { title: "Ferries" });
	await sendMessage(api, id, null, question);
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	const reply = assistantMessages(page).first();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	return reply;
}

scene(
	"calls",
	{
		checks: [
			"The closed group is one thin line in muted text, less prominent than the text of the reply.",
			"Each row of the open group has the tool's name, then the page's title and URL, and the marks and the status whole, within the row's border.",
			"A wide row is one line. A narrow one has the status at the right of the first line, and the URL and the marks on the lines below the name and the title.",
			"When there is no room for both, the URL is cut off with an ellipsis before the title, and the title stays readable.",
			"The page fetched by the app has the mark Auto-fetched; those the model fetched do not.",
			"The pages from the cache have the mark Cached, apart from the text beside it.",
			"While the tools run, the status Running is at the right end of the row of the call and of the group.",
		],
		config: withSettings({
			tools: { web_fetch: {} },
			prefetchUrls: { onError: "continue" },
		}),
	},
	async (context) => {
		const { api, llm, page, shot, site } = context;
		site.page(LONG_PATH, articleHtml(LONG_TITLE));
		site.page(HOLIDAYS_PATH, articleHtml("Holidays"));
		const url = site.url(LONG_PATH);
		// Puts the page into the cache.
		llm.reply("Read.");
		const { id } = await createConversation(api, { title: "Earlier" });
		await sendMessage(api, id, null, url);
		await waitForConversation(api, id);

		llm.replyToolCalls(
			[
				fetchCall(site.url(HOLIDAYS_PATH)),
				fetchCall(url),
				fetchCall(site.url("/missing")),
			],
			{ reasoning: "The page tells nothing about the holidays." },
		);
		llm.reply(
			"The first ferry leaves at seven in the morning. On holidays the ferries do not run.",
		);
		const reply = await openAnswered(
			context,
			`When do the ferries leave? ${url}`,
		);
		await shot("closed", { of: reply });
		await activityGroup(reply).click();
		await expect(reply.getByText("Auto-fetched")).toBeVisible();
		await shot("open", { of: reply });

		const release = site.hold("/slow");
		llm.replyToolCalls([fetchCall(site.url(`/slow?${LONG_PATH}`))]);
		const slow = await createConversation(api, { title: "Slow" });
		await sendMessage(api, slow.id, null, "When do the ferries leave?");
		await page.goto(`/c/${slow.id}`);
		const running = assistantMessages(page).first();
		await expect(running.getByText("Running")).toHaveCount(2);
		await shot("running", { of: running });
		release();
	},
);

scene(
	"open-headings",
	{
		checks: [
			"The highlight of the open heading under the pointer, and of the other open one, is square at the bottom and runs into the content below it, with no rounded corners between the two.",
			"At the top the highlight follows the corners of the frame around it, without sticking out of them or leaving a notch.",
			"The closed row's frame and highlight are rounded at all four corners.",
		],
		config: withSettings({ tools: { web_fetch: {} } }),
		views: ["light-wide", "dark-wide"],
	},
	async (context) => {
		const { llm, page, shot, site } = context;
		site.page("/fares", articleHtml("Fares of the ferries"));
		llm.replyToolCalls([
			fetchCall(site.url("/fares")),
			fetchCall(site.url("/fares")),
		]);
		llm.reply("A group pays 35 dollars each.");
		const reply = await openAnswered(context, "What do the ferries cost?");
		const group = reply.getByRole("button", { name: /web_fetch/ }).first();
		await group.click();
		const calls = reply.locator("button:has(svg.lucide-wrench)");
		await calls.first().click();
		await expect(reply.getByRole("region", { name: "Body" })).toBeVisible();
		await group.hover();
		await shot("group", { around: [group, calls.first()], zoom: true });
		await calls.first().hover();
		await shot("call", { around: [group, calls.first()], zoom: true });
		await calls.last().hover();
		await page.mouse.wheel(0, 2000);
		await calls.last().hover();
		await shot("closed", { around: [calls.last()], zoom: true });
	},
);

scene(
	"results-left-out",
	{
		checks: [
			"2 older tool results left out is in muted text with an icon, below the text of the reply and above the line of the model and the tokens, and cannot be taken for either of them or for a row of tools.",
			"Details follows it in the same line and looks like a link.",
			"In the tooltip the explanation is whole, next to the count pointed at.",
			"Nothing is cut off or runs into another element.",
		],
		config: withSettings({
			tools: { web_fetch: {} },
			elideToolResultsThreshold: 600,
		}),
	},
	async ({ api, llm, page, shot, site }) => {
		const { id } = await createConversation(api, { title: "Ferries" });
		let parentId: string | null = null;
		for (const name of ["one", "two", "three"]) {
			site.page(`/${name}`, articleHtml(`Timetable ${name}`));
			llm.replyToolCalls([fetchCall(site.url(`/${name}`))]);
			llm.reply(ARTICLE_TEXT);
			const posted = await sendMessage(api, id, parentId, "And this one?");
			parentId = postedMessage(posted, "assistant").id;
			await waitForConversation(api, id);
		}
		await page.goto(`/c/${id}`);
		const reply = assistantMessages(page).last();
		const note = reply.getByRole("button", {
			name: "2 older tool results left out",
		});
		await expect(note).toBeVisible();
		await shot("", { of: reply });
		await note.hover();
		const tooltip = page.locator("[data-slot=tooltip-content]");
		await expect(tooltip).toBeVisible();
		await shot("tooltip", { around: [reply, tooltip] });
	},
);

const ARTICLE_BODY = `
<h2>Fares</h2>
<p>The fare is <strong>35 dollars</strong>, or <code>fare = 35 * passengers</code> for a group; see <a href="/fares">the list of fares</a>.</p>
<table><thead><tr><th>Ferry</th><th>Leaves</th><th>Fare</th></tr></thead><tbody><tr><td>Fast ferry</td><td>07:00</td><td>35 dollars</td></tr><tr><td>Night ferry</td><td>21:00</td><td>20 dollars</td></tr></tbody></table>
<h3>How the fare is computed</h3>
<pre><code class="language-python">def fare(passengers: int) -> int:
    # Children travel for free.
    return 35 * passengers</code></pre>
<ul><li>Pay at the harbour.</li><li>Keep the <code>receipt</code>.</li></ul>
<blockquote><p>The night ferry has cabins.</p></blockquote>`;

scene(
	"markdown-body",
	{
		checks: [
			"The body is in a frame of its own, with its text and headings smaller and closer together than those of the reply below, so that it is not taken for the reply.",
			"In the body the inline code, the code block and the table have about the size of the text around them.",
			"The body starts with a line that reads Citation Marker: and a small chip with the name of the site, not with an ID or boxes in place of characters.",
			"Headings, bold text, the link, the list and the quote of the body can be told apart.",
			"The body looks at one with the JSON of Input and the table of Output above it: the same width, corners and about the same size of text.",
			"All of it is readable against what is behind it, in both color schemes, and nothing sticks out of its frame.",
		],
		config: withSettings({ tools: { web_fetch: {} } }),
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async (context) => {
		const { llm, shot, site } = context;
		site.page("/fares", articleHtml("Fares of the ferries", ARTICLE_BODY));
		llm.replyToolCalls([fetchCall(site.url("/fares"))]);
		llm.reply(
			"## Fares\n\nA group pays `35 * passengers`:\n\n```python\nprint(fare(4))\n```\n\n| Ferry | Fare |\n| --- | --- |\n| Fast ferry | 35 dollars |",
		);
		const reply = await openAnswered(context, "What do the ferries cost?");
		await activityGroup(reply).click();
		await reply.getByRole("button", { name: /^web_fetch / }).click();
		const body = reply.getByRole("region", { name: "Body" });
		await expect(body.getByRole("table")).toBeVisible();
		await shot("top", { of: reply });
		await body
			.getByText("The night ferry has cabins.")
			.scrollIntoViewIfNeeded();
		await shot("scrolled", { of: body, zoom: true });
	},
);

scene(
	"plain-body",
	{
		checks: [
			"The body is monospaced text on a shaded ground, as wide as the frame of Output above it.",
			"Its first line reads Citation Marker: and the ID of the source, without boxes in place of characters, and an empty line follows it.",
			"The text of the page keeps its lines, and nothing sticks out of the frame.",
		],
		config: withSettings({ tools: { web_fetch: {} } }),
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { llm, shot, site } = context;
		site.page(
			"/fares.txt",
			`Fares of the ferries\n\nFast ferry   35 dollars\nNight ferry  20 dollars\n\n${ARTICLE_TEXT}\n`,
			"text/plain; charset=utf-8",
		);
		llm.replyToolCalls([fetchCall(site.url("/fares.txt"))]);
		llm.reply("A group pays 35 dollars each.");
		const reply = await openAnswered(context, "What do the ferries cost?");
		await activityGroup(reply).click();
		await reply.getByRole("button", { name: /^web_fetch / }).click();
		await expect(reply.getByRole("region", { name: "Body" })).toContainText(
			"Night ferry",
		);
		await shot("", { of: reply });
	},
);

const KAGI_SEARCH_URL = "https://kagi.com/api/v1/search";

scene(
	"kagi-search",
	{
		checks: [
			"The rows of the calls read Search: and the query, cut off with an ellipsis when it is long; a short query is whole.",
			"The number of results, Cached and the status are whole. A wide row is one line; a narrow one has the status at the right of the first line, and the number of results and Cached on the line below.",
			"In the body the results are numbered, each with its title, citation marker, URL, date and snippet starting on lines of their own.",
			"Each citation marker is a small chip with the name of the site of the URL below it.",
			"The titles stand out from the snippets, the URLs are links, and long URLs wrap within the frame.",
			"Asterisks, brackets and underscores in titles and snippets are shown as they are, without backslashes, emphasis or links.",
		],
		config: withSettings({ tools: { kagi_search: { limit: 4 } } }),
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async (context) => {
		const { llm, server, shot } = context;
		server.toolAnswers.set(KAGI_SEARCH_URL, {
			data: {
				search: [
					{
						url: `https://ferries.example.com${LONG_PATH}`,
						title: LONG_TITLE,
						snippet:
							"The first ferry leaves Dar es Salaam at 07:00 and the last one at 16:00. In the rainy season the afternoon ferry often does not run; ask at the harbour.",
						time: "2026-12-01T09:00:00Z",
					},
					{
						url: "https://ja.example.org/ferry",
						title: "ザンジバル行きフェリーの時刻表",
						snippet:
							"ダルエスサラームからザンジバルまでは高速船で約 2 時間。雨季は欠航が増えるので、前日に確かめること。",
						time: "2026-11-15T00:00:00Z",
					},
					{
						url: "https://example.org/fares",
						title: "Fares [2026] & *discounts*",
						snippet:
							"- *Group* fares: 35~40 dollars, children 10~15; see [the list](fares) and __notes__.",
					},
					{
						url: "https://example.net/pemba",
						title: "Pemba by ferry",
						snippet: "Two ferries a week.",
					},
				],
				related_search: [
					{ url: "https://kagi.com/search?q=a", title: "zanzibar ferry price" },
				],
			},
		});
		const query =
			"timetable of the ferries between Dar es Salaam and Zanzibar in the rainy season";
		llm.replyToolCalls([
			{ name: "kagi_search", arguments: { query } },
			{ name: "kagi_search", arguments: { query: "Pemba ferry" } },
		]);
		llm.replyToolCalls([
			{ name: "kagi_search", arguments: { query } },
			{ name: "kagi_search", arguments: { query: "Pemba ferry" } },
		]);
		llm.reply("The first ferry leaves at seven.");
		const reply = await openAnswered(context, "When do the ferries leave?");
		await activityGroup(reply).click();
		await expect(reply.getByText("Cached")).toHaveCount(2);
		await shot("rows", { of: reply });
		await reply
			.getByRole("button", { name: /^kagi_search .*Cached/ })
			.first()
			.click();
		const body = reply.getByRole("region", { name: "Body" });
		await expect(body.getByText("Pemba by ferry")).toBeVisible();
		await shot("body", { of: body });
		await body.getByText("Pemba by ferry").scrollIntoViewIfNeeded();
		await shot("body-end", { of: body });
	},
);

scene(
	"web-search",
	{
		checks: [
			"Without opening a row it can be told whether the web was searched (Search:), a page was opened (Open:) or looked through (Find:).",
			"Long queries and URLs are cut off with an ellipsis, and the number of results and the status are whole within the row's border.",
			"The search without a result reads web_search and Aborted, and nothing in it looks as if it were still running; the failed one reads web_search and Error.",
			"The open search tells in muted text that the provider ran it, then has a list headed Search results in a frame of its own, with Input and Output below.",
			"The URLs of the list look like links, but for the one that is not a web address; long ones wrap within the frame.",
		],
	},
	async ({ api, page, shot }) => {
		const url = `https://ferries.example.com${LONG_PATH}`;
		const searches: { output?: JsonObject; isError?: boolean }[] = [
			{
				output: {
					action: {
						type: "search",
						queries: [
							"timetable of the ferries between Dar es Salaam and Zanzibar in the rainy season",
							"Pemba ferry",
						],
					},
					sources: [
						"https://example.com/ferries",
						url,
						"javascript:alert(1)",
						...Array.from(
							{ length: 12 },
							(_, i) => `https://example.org/harbours/${i + 1}`,
						),
					].map((found) => ({ type: "url", url: found })),
				},
			},
			{
				output: {
					action: { type: "search", queries: ["Pemba ferry"] },
					sources: [{ type: "url", url }],
				},
			},
			{ output: { action: { type: "openPage", url } } },
			{
				output: {
					action: { type: "openPage", url: "https://example.com/ferries" },
				},
			},
			{ output: { action: { type: "findInPage", url, pattern: "holidays" } } },
			{ output: { status: "failed" }, isError: true },
			{},
		];
		const { conversationId } = await importConversation(api, {
			title: "Ferries",
			messages: [
				{ key: "ask", role: "user", content: "When do the ferries leave?" },
				{
					key: "reply",
					role: "assistant",
					content: [
						...searches.flatMap(({ output, isError = false }, i) => {
							const call = {
								toolCallId: `ws_${i}`,
								toolName: "web_search",
								providerExecuted: true as const,
							};
							return [
								{ type: "tool-call" as const, input: {}, ...call },
								...(output === undefined
									? []
									: [
											{
												type: "tool-result" as const,
												isError,
												output,
												...call,
											},
										]),
							];
						}),
						{
							type: "text",
							text: "The first ferry leaves at seven. ([example.com](https://example.com/ferries))",
						},
					],
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const reply = assistantMessages(page).first();
		await activityGroup(reply).click();
		const first = reply.getByRole("button", { name: /^web_search Search:/ });
		await expect(first).toHaveCount(2);
		await shot("rows", { of: reply });
		await first.first().click();
		await expect(
			reply.getByRole("heading", { name: "Search results" }),
		).toBeVisible();
		await shot("open", { of: reply });
	},
);

const OUTPUTS: readonly {
	toolName: string;
	input: JsonObject;
	output: JsonObject;
	isError?: boolean;
}[] = [
	{
		toolName: "web_fetch",
		input: { url: `https://ferries.example.com${LONG_PATH}` },
		output: {
			url: `https://ferries.example.com${LONG_PATH}`,
			finalUrl: `https://ferries.example.com${LONG_PATH}`,
			status: null,
			title: LONG_TITLE,
			source: "kagi_extract",
			fallbackFrom: {
				error: "http_error",
				message: "The server answered with HTTP status 403 (Forbidden)",
				status: 403,
			},
			fetchedAt: "2026-12-29T03:12:45.123Z",
			totalChars: 45_000,
			offset: 0,
			nextOffset: 20_000,
			truncated: true,
			cached: false,
		},
	},
	{
		toolName: "kagi_search",
		input: { query: "Pemba ferry" },
		output: {
			query: "Pemba ferry",
			offset: 0,
			results: 4,
			nextOffset: null,
			cached: true,
			fetchedAt: "2026-12-29T03:12:45.123Z",
			relatedSearches: [
				"zanzibar ferry price",
				"ザンジバル フェリー 時刻表",
				"timetable of the ferries between Dar es Salaam and Pemba in the rainy season",
			],
		},
	},
	{
		toolName: "search_project_documents",
		input: { query: "ferry" },
		output: {
			query: "ferry",
			results: [
				{
					documentId: "5e0c7a52-3c1f-4d0e-9a55-0f6f3f1f2f10",
					name: "2026-12-01-interview-transcripts-with-the-harbour-master-final-version.md",
					offset: 18_250,
					snippet: `…${ARTICLE_TEXT.repeat(2)}`,
					citationMarker: citeMarker(["turn0file0"]),
				},
				{
					documentId: "b8f1f6de-0b63-4c39-8f0b-6d2f8f6b7c11",
					name: "調査報告書.pdf",
					offset: 0,
					snippet:
						"ザンジバルとダルエスサラームを結ぶ船は一日に四便ある。\n雨季には風が強く、欠航が増える。",
					citationMarker: citeMarker(["turn0file1"]),
				},
			],
		},
	},
	{
		toolName: "kagi_search",
		input: { query: "ferry prices" },
		isError: true,
		output: {
			query: "ferry prices",
			error: {
				code: "http_error",
				message: "Kagi answered with HTTP status 400",
				status: 400,
				details: [
					{ code: "search.invalid_page", message: "The page is out of range" },
					{ code: "search.limit" },
				],
			},
		},
	},
	{
		toolName: "lookup_harbour",
		input: {},
		output: {
			none: null,
			empty: "",
			noItems: [],
			noMembers: {},
			markup: "<b>Not bold</b> and **not bold**\n\tIndented",
			mixed: [1, { harbour: "Pemba" }],
			harbour: { berths: { north: { length: 120, free: true } } },
		},
	},
];

scene(
	"outputs",
	{
		checks: [
			"Output is a table with a muted name at the left of each row and its value right beside it, not JSON; Input above it is still JSON, and the two frames are equally wide.",
			"Names and short values are whole on one line; long texts and URLs wrap between the borders of their cell at a readable width.",
			"URLs look like links, and other texts do not.",
			"In fetch the members of fallbackFrom, and in error those of error, are a table inside the cell, and it is clear which name they belong to.",
			"In search the related searches are a list with bullets.",
			"In documents each document found is one row under the names documentId, name, offset, snippet and citationMarker, the snippet being the widest column in the wide views.",
			"In documents each citationMarker reads as the ID of a source, without boxes in place of characters.",
			"A table too wide for a narrow screen, as in documents, is cut off at the frame's border, to be scrolled; fetch and search fit without that.",
			"In error the second of the details has an empty cell under message.",
			'In any, null, "", [] and {} are in muted monospaced text, apart from the texts; the tags and asterisks of markup are shown as written, on two lines; mixed and the value of north are JSON on a shaded ground.',
			"All of it is readable against what is behind it, and nothing sticks out of the frame.",
		],
	},
	async ({ api, page, shot }) => {
		const { conversationId } = await importConversation(api, {
			title: "Outputs",
			messages: [
				{ key: "ask", role: "user", content: "When do the ferries leave?" },
				{
					key: "reply",
					role: "assistant",
					content: [
						...OUTPUTS.flatMap(
							({ toolName, input, output, isError = false }, i) => [
								{
									type: "tool-call" as const,
									toolCallId: `call_${i}`,
									toolName,
									input,
								},
								{
									type: "tool-result" as const,
									toolCallId: `call_${i}`,
									toolName,
									isError,
									output,
								},
							],
						),
						{ type: "text", text: "The first ferry leaves at seven." },
					],
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const reply = assistantMessages(page).first();
		await activityGroup(reply).click();
		const calls = reply.locator("button:has(svg.lucide-wrench)");
		await expect(calls).toHaveCount(OUTPUTS.length);
		for (const [i, name] of [
			"fetch",
			"search",
			"documents",
			"error",
			"any",
		].entries()) {
			await calls.nth(i).click();
			await expect(reply.getByRole("region", { name: "Output" })).toBeVisible();
			await shot(name, { of: calls.nth(i).locator("xpath=..") });
			await calls.nth(i).click();
			await expect(reply.getByRole("region", { name: "Output" })).toHaveCount(
				0,
			);
		}
	},
);

scene(
	"web-search-settings",
	{
		checks: [
			"In the dialog a small gray badge, Provider-specific, is beside the name of web_search and of no other tool.",
			"While web_search is off, a muted line under its description tells the types of the providers that have it.",
			"Once it is on, that line is in the color of warnings and tells that generations will fail with the chosen provider.",
			"On the settings page the types are told in a muted line between the description of web_search and its options.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const webSearch = dialog.getByRole("switch", { name: "web_search" });
		await expect(dialog.getByText(/^Available only/)).toBeVisible();
		await webSearch.scrollIntoViewIfNeeded();
		await shot("off", { around: [dialog] });
		await webSearch.click();
		const warning = dialog.getByText(/^The chosen provider does not/);
		await expect(warning).toBeVisible();
		await warning.scrollIntoViewIfNeeded();
		await shot("on", { around: [dialog] });
		await page.goto("/settings/tools");
		const section = page.getByRole("region", { name: "web_search" });
		await expect(section).toBeVisible();
		await shot("page", { of: section });
	},
);

scene(
	"unsaved-options",
	{
		checks: [
			"Save and Reset to defaults are beside each other, equally high and not dimmed, with Unsaved changes in small muted text beside or under them.",
			"The question tells in one sentence that the options of the two tools have not been saved, and its texts and buttons are within the dialog.",
			"After saving, a notice says Saved, Save is dimmed, and neither Unsaved changes nor Saved is beside the buttons.",
		],
	},
	async ({ page, shot }) => {
		await page.goto("/settings/tools");
		const section = page.getByRole("region", { name: "web_fetch" });
		await section.getByLabel("maxChars").fill("40000");
		await expect(section.getByText("Unsaved changes")).toBeVisible();
		await shot("unsaved", { of: section });

		const other = page.getByRole("region", { name: "kagi_search" });
		await other.getByRole("textbox").first().fill("5");
		await page.getByRole("link", { name: "Presets", exact: true }).click();
		const question = page.getByRole("dialog");
		await expect(question).toContainText("have not been saved");
		await shot("question", { around: [question], margin: 40 });
		await question.getByRole("button", { name: "Keep editing" }).click();
		await expect(question).toHaveCount(0);

		await section.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Saved", { exact: true })).toBeVisible();
		await expect(section.getByText("Unsaved changes")).toHaveCount(0);
		await section
			.getByRole("button", { name: "Reset to defaults" })
			// Clear of the notice at the bottom of a narrow screen.
			.evaluate((button) => button.scrollIntoView({ block: "center" }));
		await shot("saved");
	},
);

scene(
	"prefetch-failed",
	{
		checks: [
			"The error is in a red frame, telling first that the URLs could not be fetched.",
			"Each failed URL is on lines of its own with the code of its error, and the long URL wraps within the frame; the page that was fetched is not listed.",
			"The group above tells how many calls failed.",
			"The details show the same URLs and codes under Error.",
		],
		config: withSettings({ prefetchUrls: { onError: "fail" } }),
		views: ["light-wide", "dark-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot, site } = context;
		site.page("/ok", articleHtml("Ferries"));
		const reply = await openAnswered(
			context,
			`Compare ${site.url(LONG_PATH)} with ${site.url("/ok")} and http://ferries.invalid/fares`,
		);
		await expect(
			reply.getByRole("list", { name: "Failed URLs" }).getByRole("listitem"),
		).toHaveCount(2);
		await shot("reply", { of: reply });
		const details = await openGenerationDetails(page, reply);
		const error = details.getByRole("region", { name: "Error" });
		await expect(error).toBeVisible();
		await shot("details", { of: error });
	},
);

scene(
	"prefetch-field",
	{
		checks: [
			"URL prefetch has a heading like the fields around it, a sentence telling what it does, and the select beside or above Max URLs, aligned.",
			"The open select has its options whole, and they tell what happens when a page cannot be fetched.",
			"With the prefetch on, the switch of web_fetch is on and faded, with In use by the URL prefetch under the tool's name.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const select = dialog.getByRole("combobox", { name: "Prefetch" });
		await select.scrollIntoViewIfNeeded();
		await select.click();
		const options = page.getByRole("listbox").getByRole("option");
		await expect(options.first()).toBeVisible();
		await shot("options");
		await options.last().click();
		await expect(dialog.getByLabel("Max URLs")).toBeVisible();
		const locked = dialog.getByText("In use by the URL prefetch");
		await expect(locked).toBeVisible();
		await dialog.getByLabel("Max URLs").scrollIntoViewIfNeeded();
		await shot("field", { around: [dialog] });
		await locked.scrollIntoViewIfNeeded();
		await shot("tool", { around: [dialog] });
	},
);

scene(
	"list-failed",
	{
		checks: [
			"Under Tools a red line tells that the tools could not be loaded, and why.",
			"The tool that is on is still shown with its switch and its options, and not called unavailable.",
			"The options that cannot be described are still shown in a way that can be edited.",
		],
		config: withSettings({ tools: { web_fetch: { maxChars: 4000 } } }),
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.route("**/api/tools", (route) =>
			route.fulfill({
				status: 500,
				json: {
					error: { code: "internal_error", message: "Internal server error" },
				},
			}),
		);
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const error = dialog.getByText(/^Could not load the tools/);
		await expect(error).toBeVisible({ timeout: 15_000 });
		const maxSteps = dialog.getByLabel("Max steps");
		await maxSteps.scrollIntoViewIfNeeded();
		await shot("", { around: [dialog] });
	},
);
