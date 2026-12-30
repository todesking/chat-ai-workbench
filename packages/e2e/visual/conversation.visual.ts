import type { Config, ContentPart } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	createProject,
	importConversation,
	postedMessage,
	regenerate,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { openReply, type SceneContext, scene } from "../src/scene.ts";
import { DEFAULT_PRESET_ID, e2eConfig, PROVIDER } from "../src/server.ts";
import { settledScrollTop, wheel } from "../src/thread-scroll.ts";
import {
	asideAssistantMessages,
	asideMessageBox,
	asidePane,
	assistantMessages,
	chooseRegenerate,
	conversationActions,
	mainThread,
	messageBox,
} from "../src/ui.ts";

const LONG_MODEL =
	"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";

function longModelConfig(llmURL: string): Config {
	return {
		...e2eConfig(llmURL),
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: "Fake",
				settings: { provider: PROVIDER, model: LONG_MODEL },
			},
		],
	};
}

const PARAGRAPH =
	"The ferries leave the harbour in the morning and in the afternoon, and their number changes with the wind, the tide and the season of the year.";

function paragraphs(count: number): string {
	return Array.from({ length: count }, () => PARAGRAPH).join("\n\n");
}

const CODE = [
	"```ts",
	...Array.from(
		{ length: 14 },
		(_, i) =>
			`const departure${i} = timetable.at(${i}); // the ferry number ${i}`,
	),
	"```",
].join("\n");

const MATH = String.raw`$$
\begin{pmatrix}
\sum_{k=1}^{n} \frac{x_k^2}{1 + \sqrt{y_k}} \\
\int_0^1 \frac{x}{\sqrt{1 - x^2}} dx \\
\prod_{k=1}^{n} \frac{a_k}{b_k} \\
\lim_{n \to \infty} \frac{1}{n}
\end{pmatrix}
$$`;

const LONG_REPLY = [
	paragraphs(6),
	CODE,
	paragraphs(8),
	MATH,
	paragraphs(10),
].join("\n\n");

// Scrolls the main thread until the middle of `element` is behind the last
// row of the reply, which stays above the composer.
async function scrollBehindRow(message: Locator, element: Locator) {
	const row = message.getByRole("button", { name: "Copy", exact: true }).last();
	const rowBox = await row.boundingBox();
	if (rowBox === null) throw new Error("The reply has no last row");
	await element.evaluate((e, y) => {
		const box = e.getBoundingClientRect();
		e.closest("section")?.scrollBy(0, box.top + box.height / 2 - y);
	}, rowBox.y);
}

scene(
	"reading",
	{
		checks: [
			"The header is over the thread, with nothing of the reply showing through it, and its title and buttons are on one line; the reply fades out right below it, without a line.",
			"The reply's last row and the composer are over the thread, and no text, code or formula shows through them, between them or under the composer.",
			"The code block, and the formula in its image, fade out smoothly right above the last row, without a line.",
			"In the image `end`, the end of the reply is clear of the last row, and none of it is faded.",
			"The open Regenerate menu is over the row and the text, whole.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		const { message } = await openReply(context, LONG_REPLY, {
			title: "Ferries between Dar es Salaam and Zanzibar",
		});
		await expect(messageBox(page)).toBeVisible();
		// Unlike a script's scrolling, the wheel ends keeping the reply's start
		// in place.
		await wheel(page, mainThread(page), -100);
		await settledScrollTop(mainThread(page));
		await mainThread(page).evaluate((e) => e.scrollTo(0, 0));
		await scrollBehindRow(message, message.locator("pre").first());
		await shot("code");
		await scrollBehindRow(message, message.locator(".katex-display"));
		await shot("math");
		await message.getByRole("button", { name: "Regenerate" }).click();
		await expect(page.getByRole("menu")).toBeVisible();
		await shot("menu", { around: [page.getByRole("menu")], margin: 100 });
		await page.keyboard.press("Escape");
		await mainThread(page).evaluate((e) => e.scrollTo(0, e.scrollHeight));
		await shot("end");
	},
);

scene(
	"header",
	{
		checks: [
			"No line parts the header from the thread: when scrolled, the text fades smoothly into the background right below the header, and nothing of the thread shows in the header or above it.",
			"At the top of the thread the first message is clear of the header, and none of it is faded.",
			"The three icons at the right are close together as a group, apart from the title, and level with it; the first is a plain list.",
			"In a project, a muted folder icon comes before the project's name, level with it, and the icon is whole where the name is cut off.",
		],
	},
	async ({ api, page, shot }) => {
		const project = await createProject(
			api,
			"Field notes of the East African coast survey",
		);
		const header = mainThread(page).locator("header");
		for (const [name, projectId] of [
			["", undefined],
			["in-project", project.id],
		] as const) {
			const { conversationId } = await importConversation(api, {
				title: "How do the ferries run in the rainy season of the islands?",
				projectId,
				source: { service: "chatgpt", id: projectId ?? "outside" },
				messages: [
					{ key: "question1", role: "user", content: "When do they leave?" },
					{ key: "answer1", role: "assistant", content: paragraphs(6) },
					{ key: "question2", role: "user", content: "And the luggage?" },
					{ key: "answer2", role: "assistant", content: paragraphs(12) },
				],
			});
			await page.goto(`/c/${conversationId}`);
			await expect(assistantMessages(page)).toHaveCount(2);
			await expect(
				header.getByRole("link", { name: project.name }),
			).toHaveCount(projectId === undefined ? 0 : 1);
			await wheel(page, mainThread(page), -10_000);
			await settledScrollTop(mainThread(page));
			await shot(name);
			// Leaves a line of text cut through by the header's bottom edge.
			await header.evaluate((e) => {
				const text = e.closest("section")?.querySelectorAll("article p")[2];
				const top = text?.getBoundingClientRect().top ?? 0;
				const { bottom } = e.getBoundingClientRect();
				e.closest("section")?.scrollBy(0, top + 8 - bottom);
			});
			await shot(`${name === "" ? "" : `${name}-`}scrolled`);
		}
	},
);

scene(
	"header-menu",
	{
		checks: [
			"The button of the menu, three dots, is the last one at the right of the header, in line with the icons before it and highlighted while the menu is open.",
			"The menu is right under its button, aligned with its right edge, over the thread and whole within the screen.",
			"It lists Rename…, Regenerate title, Move to project…, Remove from project and, in red, Delete, each on one line.",
		],
	},
	async ({ api, page, shot }) => {
		const project = await createProject(
			api,
			"Field notes of the East African coast survey",
		);
		const { conversationId } = await importConversation(api, {
			title: "How do the ferries run in the rainy season of the islands?",
			projectId: project.id,
			messages: [
				{ key: "question", role: "user", content: "When do they leave?" },
				{ key: "answer", role: "assistant", content: paragraphs(6) },
			],
		});
		await page.goto(`/c/${conversationId}`);
		await expect(assistantMessages(page)).toHaveCount(1);
		await expect(
			mainThread(page).getByRole("link", { name: project.name }),
		).toBeVisible();
		await conversationActions(page).click();
		await expect(page.getByRole("menuitem")).toHaveCount(5);
		await shot();
	},
);

scene(
	"image-links",
	{
		checks: [
			"The images of the reply are links in the link color, and can be told from links to pages.",
			"An image icon comes before the text of each image link, on the same line as its start, also in the heading, within the sentence and in the table.",
			"The link to a page and the image that links to a page have no icon.",
			"Where an image link wraps to the next line, its icon goes with it: no icon is left at the end of a line or past the right edge of the text.",
			"The images without a text show their address, wrapped within the reply.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { message } = await openReply(
			context,
			[
				"The harbour is shown here:",
				"![The harbour of Zanzibar at dawn](https://images.example.com/harbour.jpg)",
				"![](https://images.example.com/photos/2026/12/zanzibar-harbour-at-dawn-original-size.jpg)",
				"See also [the timetable](https://ferries.example.com/timetable).",
				"## Map of ![the old town](https://images.example.com/town.png)",
				"The ferry ![seen from the pier](https://images.example.com/ferry.jpg) leaves twice a day, and [![its operator's logo](https://images.example.com/logo.png)](https://ferries.example.com) leads to the operator.",
				"The ferry from the old harbour leaves twice a day, as ![Harbour view at dawn](https://images.example.com/view.jpg) shows.",
				"| Place | Picture |\n| --- | --- |\n| Fort | ![The fort](https://images.example.com/fort.jpg) |",
			].join("\n\n"),
		);
		await context.shot("", { of: message });
	},
);

scene(
	"refetch-failed",
	{
		checks: [
			"The notice with a warning icon is above the thread, clear of the header and the composer, and the thread stays as it was below it.",
			"On the narrow screen with the aside open, the aside covers the page, and the text typed in it is still there.",
		],
		views: ["light-wide", "dark-wide", "light-narrow"],
	},
	async (context) => {
		const { api, llm, page, shot, view } = context;
		const { conversationId, replyId } = await openReply(context, PARAGRAPH, {
			title: "Ferries between Dar es Salaam and Zanzibar",
		});
		if (view.endsWith("narrow")) {
			llm.reply("Twice a day.");
			const aside = await sendAside(
				api,
				conversationId,
				replyId,
				"The ferries leave the harbour",
				"How often?",
			);
			await waitForConversation(api, conversationId);
			const leaf = postedMessage(aside, "assistant").id;
			await page.goto(`/c/${conversationId}?aside=${leaf}`);
			await expect(asideAssistantMessages(page)).toContainText("Twice a day.");
			await asideMessageBox(page).fill("Typed but not sent");
		}
		await page.route(/\/api\/conversations\/[^/?]+$/, (route) =>
			route.fulfill({
				status: 500,
				json: { error: { code: "internal_error", message: "Disk I/O error" } },
			}),
		);
		// The change of the title makes the page fetch the conversation again.
		await api.api.conversations[":id"].$patch({
			param: { id: conversationId },
			json: { title: "Changed" },
		});
		await expect(
			page.getByText(/^Could not get the latest version/),
		).toBeAttached({ timeout: 15_000 });
		await shot();
	},
);

scene(
	"load-failed",
	{
		checks: [
			"Under the heading Conversation a red line tells that the conversation could not be loaded, and why; it is readable on the background.",
			"The page of a conversation that does not exist tells so in gray, not in red.",
			"The page has no composer, and the sidebar or its button is as on the other pages.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ page, shot }) => {
		await page.goto("/c/missing");
		await expect(
			page.getByText("This conversation does not exist."),
		).toBeVisible();
		await shot("missing");
		await page.route(/\/api\/conversations\/[^/?]+$/, (route) =>
			route.fulfill({
				status: 400,
				json: { error: { code: "bad_request", message: "Disk I/O error" } },
			}),
		);
		await page.reload();
		await expect(
			page.getByText("Could not load the conversation: Disk I/O error"),
		).toBeVisible();
		await shot("failed");
	},
);

function toolParts(
	toolName: string,
	id: string,
	isError: boolean,
): ContentPart[] {
	const url = `https://example.com/${id}`;
	return [
		{ type: "tool-call", toolCallId: id, toolName, input: { url } },
		{
			type: "tool-result",
			toolCallId: id,
			toolName,
			isError,
			output: isError
				? { code: "http_error", message: "HTTP 404" }
				: { url, title: `Page ${id}` },
		},
	];
}

const TOOLS = [
	"web_fetch",
	"kagi_search",
	"search_project_documents",
	"read_project_document",
	"translate_document",
	"summarize_spreadsheet",
];

scene(
	"activity",
	{
		checks: [
			"The closed group is one line in a thin border, its summary cut off with an ellipsis when it is long, and the number of errors whole at its right.",
			"In the open group the reasoning and the tool calls are told apart from the text of the reply, and each call's status is at its right.",
		],
	},
	async ({ api, page, shot }) => {
		const reasoning: ContentPart = {
			type: "reasoning",
			text: "The timetable may have changed, so I should look at the **current** one.",
		};
		const { conversationId } = await importConversation(api, {
			title: "Activity",
			messages: [
				{
					key: "question",
					role: "user",
					content: "When do the ferries leave?",
				},
				{
					key: "answer",
					role: "assistant",
					model: "gpt-5.5",
					content: [
						reasoning,
						...TOOLS.flatMap((name, i) => [
							...toolParts(name, `a${i}`, i % 3 === 1),
							...toolParts(name, `b${i}`, false),
						]),
						{ type: "text", text: "Let me check one more page." },
						reasoning,
						...toolParts("web_fetch", "c", true),
						{ type: "text", text: "They leave at seven in the morning." },
					],
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const message = assistantMessages(page);
		const groups = message.getByRole("button", { name: /^Reasoning/ });
		await expect(groups).toHaveCount(2);
		await groups.last().click();
		await expect(message.getByText("The timetable may have")).toBeVisible();
		await shot("", { of: message });
	},
);

scene(
	"compaction",
	{
		checks: [
			"Each Earlier history compacted is centered between two thin lines across the reply, in muted text with an icon, and cannot be taken for the text of the reply or for a row of tools.",
			"The group of reasoning and tools before the first of them and the one after it are apart, each in a border of its own.",
			"In the tooltip the explanation is whole, next to the divider pointed at.",
			"No divider is cut off or wraps.",
		],
	},
	async ({ api, page, shot }) => {
		const compaction: ContentPart = {
			type: "compaction",
			providerMetadata: { openai: { itemId: "cmp", encryptedContent: "enc" } },
		};
		const reasoning: ContentPart = { type: "reasoning", text: PARAGRAPH };
		const { conversationId } = await importConversation(api, {
			title: "Compaction",
			messages: [
				{
					key: "question",
					role: "user",
					content: "When do the ferries leave?",
				},
				{
					key: "answer",
					role: "assistant",
					model: "gpt-5.5",
					content: [
						reasoning,
						...toolParts("web_fetch", "a", false),
						compaction,
						reasoning,
						...toolParts("web_fetch", "b", false),
						{ type: "text", text: PARAGRAPH },
						compaction,
						{ type: "text", text: "They leave at seven in the morning." },
					],
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const message = assistantMessages(page);
		const dividers = message.getByRole("button", {
			name: "Earlier history compacted",
		});
		await expect(dividers).toHaveCount(2);
		await shot("", { of: message });
		await dividers.last().hover();
		await expect(page.locator("[data-slot=tooltip-content]")).toBeVisible();
		await shot("tooltip", { around: [message], margin: 40 });
	},
);

const TRAVEL_REPLY = [
	"## Ferries",
	PARAGRAPH,
	"### The timetable of the fast ferries in the rainy season and in the dry one",
	PARAGRAPH,
	"#### Exceptions on holidays",
	PARAGRAPH,
	"## Fares",
	PARAGRAPH,
].join("\n\n");

const LUGGAGE_REPLY = `## Luggage\n\n${paragraphs(8)}`;

// Replies to `question` besides the one shown.
function otherVersions(question: string, count: number) {
	return Array.from({ length: count }, (_, i) => ({
		key: `${question}-version${i + 1}`,
		parentKey: question,
		role: "assistant" as const,
		content: PARAGRAPH,
	}));
}

scene(
	"table-of-contents",
	{
		checks: [
			"The entries are indented by their level, the questions being the least indented and in a heavier font.",
			"Long labels are cut off with an ellipsis within the column.",
			"The entry being read is highlighted, and only that one.",
			"The button of the table of contents looks pressed while the column is shown.",
			"The first question has a 12 and the second one a 3 at the right end of their entries, aligned with each other, and no heading has a number.",
			"The numbers are readable but quieter than the questions, also on the highlighted entry in the images named question.",
		],
	},
	async ({ api, page, shot, view }) => {
		const { conversationId } = await importConversation(api, {
			title: "Travel",
			messages: [
				{
					key: "question1",
					role: "user",
					content:
						"How do I get to Zanzibar, and what should I know before I leave?",
				},
				...otherVersions("question1", 11),
				{
					key: "answer1",
					parentKey: "question1",
					role: "assistant",
					content: TRAVEL_REPLY,
				},
				{ key: "question2", role: "user", content: "And the luggage?" },
				...otherVersions("question2", 2),
				{
					key: "answer2",
					parentKey: "question2",
					role: "assistant",
					content: LUGGAGE_REPLY,
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		await expect(assistantMessages(page)).toHaveCount(2);
		const button = page.getByRole("button", { name: "Table of contents" });
		await button.click();
		const toc = page.getByRole("navigation", { name: "Table of contents" });
		const choose = async (name: string) => {
			await toc.getByRole("button", { name }).click();
			if (view.endsWith("narrow")) {
				// Choosing an entry closed the sheet.
				await expect(toc).toBeHidden();
				await button.click();
			}
			await expect(toc.locator("[aria-current=location]")).toContainText(name);
			await page.mouse.move(300, 500);
		};
		await choose("Fares");
		await shot();
		await choose("How do I get to Zanzibar");
		await shot("question");
	},
);

// Opens a question's second of three replies, which has an aside with two
// versions of its reply.
async function openVersions(context: SceneContext): Promise<Locator> {
	const { api, llm, page } = context;
	const { conversationId, message } = await openReply(
		context,
		"First version.",
	);
	const { messages } = await waitForConversation(api, conversationId);
	const questionId = messages.find((m) => m.role === "user")?.id ?? "";
	llm.reply("Second version, with an aside.");
	const second = await regenerate(api, conversationId, questionId);
	await waitForConversation(api, conversationId);
	llm.reply("Third version.");
	await regenerate(api, conversationId, questionId);
	await waitForConversation(api, conversationId);
	const secondId = postedMessage(second, "assistant").id;
	const aside = await sendAside(
		api,
		conversationId,
		secondId,
		"with an aside",
		"What is it?",
	);
	await waitForConversation(api, conversationId);
	await regenerate(api, conversationId, postedMessage(aside, "user").id);
	await waitForConversation(api, conversationId);
	await page.goto(`/c/${conversationId}?m=${secondId}`);
	await expect(message).toContainText("Second version");
	return message;
}

async function openAsideFromRow(page: Page, message: Locator) {
	await message.getByRole("button", { name: "1 aside" }).click();
	await page.getByRole("menuitem").click();
	await expect(asidePane(page)).toBeVisible();
}

scene(
	"last-row",
	{
		checks: [
			"The model, the number of tokens and the date and time, separated by middle dots, are muted at the left, and the aside's button, the version switcher (2/3, or 2/2) and the action icons are at the right, on the same line where there is room.",
			"The question's date and time are at the left of its buttons, in the same size and color as those of the reply.",
			"The Regenerate button shows two arrows and a small arrow of a menu.",
			"On the narrow screen and in the aside, what does not fit goes to another line without anything cut off or overlapping.",
			"In the aside, the row and the composer have the background of what is around them.",
		],
		config: longModelConfig,
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		const message = await openVersions(context);
		await expect(message.getByText("2/3")).toBeVisible();
		await shot("main", { around: [message] });
		await openAsideFromRow(page, message);
		await expect(
			asideAssistantMessages(page).last().getByText("2/2"),
		).toBeVisible();
		await shot("aside");
	},
);

scene(
	"ended-early",
	{
		checks: [
			"Except in the images named end, the start of the reply is at the top of the thread and its last row is right above the composer.",
			"The last row starts with Failed in red, or with Aborted in the color of warnings, in a heavier font than the muted model, tokens and time after it.",
			"Failed and Aborted are easy to read on the background, and stand out from the rest of the row.",
			"On the narrow screen the long model name wraps without anything cut off or overlapping, and the buttons are whole.",
			"In the images named end, the box with the error is above the row, and Aborted is only in the row.",
		],
		config: longModelConfig,
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, llm, page, shot }) => {
		llm.usage = () => ({ prompt_tokens: 1_234_567, completion_tokens: 8_900 });
		for (const outcome of ["Failed", "Aborted"] as const) {
			const { id } = await createConversation(api, { title: "Ferries" });
			// The first step's tokens are known when the second one ends early.
			llm.replyToolCalls([{ name: "web_fetch", arguments: { url: "none" } }]);
			const stream = llm.replyStream();
			const posted = await sendMessage(
				api,
				id,
				null,
				"When do the ferries leave?",
				{ tools: { web_fetch: {} } },
			);
			await stream.send(paragraphs(16));
			await page.goto(`/c/${id}`);
			const message = assistantMessages(page);
			await expect(message.getByText(PARAGRAPH)).toHaveCount(16);
			if (outcome === "Failed") await stream.abort();
			else {
				await api.api.generations[":id"].abort.$post({
					param: { id: posted.generation?.id ?? "" },
				});
			}
			await waitForConversation(api, id);
			await page.reload();
			await expect(message.getByText(outcome, { exact: true })).toBeVisible();
			await shot(outcome.toLowerCase());
			await wheel(page, mainThread(page), 10_000);
			await settledScrollTop(mainThread(page));
			await shot(`${outcome.toLowerCase()}-end`);
		}
	},
);

scene(
	"regenerate-failed",
	{
		checks: [
			"The error is in red beside the dialog's buttons, or under them on the narrow screen, readable, clear of them and within the dialog.",
			"Nothing is over the dialog.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		const { message } = await openReply(context, "The first ferry is at 7.");
		await page.route("**/api/conversations/*/messages", (route) =>
			route.fulfill({
				status: 500,
				json: {
					error: {
						code: "internal",
						message: "The database could not be written: disk I/O error",
					},
				},
			}),
		);
		await chooseRegenerate(page, message, "Regenerate with changes…");
		const dialog = page.getByRole("dialog", {
			name: "Regenerate with changes",
		});
		await dialog.getByRole("button", { name: "Regenerate" }).click();
		await expect(dialog.getByRole("alert")).toBeVisible();
		await shot();
	},
);
