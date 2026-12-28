import {
	createConversation,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { dragSelect } from "../src/selection.ts";
import {
	asidePane,
	assistantMessages,
	mainThread,
	userMessages,
} from "../src/ui.ts";

const LONG_TITLE =
	"How do the ferries between Dar es Salaam and Zanzibar run in the rainy season, and which of them takes cars?";
const LONG_URL =
	"https://ferries.example.com/timetables/2026/12/dar-es-salaam-to-zanzibar?season=rainy&cars=yes&class=second";

scene(
	"results",
	{
		checks: [
			"The found words have an orange background in the titles and in the texts, and are readable on it.",
			"Each result is a card with its title, a muted line with the date and the number of hits, and the hits with their role; the hits on another branch and in an aside have a badge telling so.",
			"The badges are small, gray and without a border, readable, and still told from the row in the image `pointed`, where the pointer is on their hit.",
			"Long titles, texts and URLs wrap within the card, and nothing is cut off.",
			"The number of hits not shown (+N more) is at the end of its card.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		await importConversation(api, {
			title: LONG_TITLE,
			activeLeafKey: "answer",
			messages: [
				{
					key: "question",
					role: "user",
					content: `I found the page ${LONG_URL} about the ferries, but it tells nothing about the cars and I do not know whom to ask, as the office is closed until the end of the month.`,
				},
				{
					key: "answer",
					role: "assistant",
					content: "Two of them take cars.",
				},
				{
					key: "otherAnswer",
					parentKey: "question",
					role: "assistant",
					content: "The ferries on the other branch.",
				},
				{
					key: "aside",
					parentKey: "answer",
					role: "user",
					content: "Which ferries?",
					aside: { quote: "take cars" },
				},
				{ key: "asideAnswer", role: "assistant", content: "The slow ferries." },
			],
		});
		await importConversation(api, {
			title: "日本語の会話",
			messages: [
				{
					key: "question",
					role: "user",
					content: "ザンジバルの ferries について日本語で教えて。",
				},
			],
		});
		await page.goto("/search?q=ferries");
		await expect(
			page
				.getByRole("list", { name: "Search results" })
				.getByRole("heading", { level: 2 }),
		).toHaveCount(2);
		await shot();
		const hit = page
			.getByRole("list", { name: "Hits" })
			.getByRole("link", { name: /Other branch/ });
		await hit.hover();
		await shot("pointed", { around: [hit], zoom: true });
	},
);

scene(
	"highlight",
	{
		checks: [
			"The found words are orange, and readable, in the messages of the user and of the assistant.",
			"The aside's mark is yellow and told from the found words, also where one is in the mark.",
			"The selection is told from both, and the found word in it is still readable.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async ({ api, page, shot }) => {
		const { conversationId, messageIds } = await importConversation(api, {
			title: "Ferries",
			activeLeafKey: "answer",
			messages: [
				{
					key: "question",
					role: "user",
					content: "When do the ferries leave?",
				},
				{
					key: "answer",
					role: "assistant",
					content:
						"The first ferries leave at seven, and the slow ferries at noon.\n\nIn the rainy season some ferries wait for the tide before they leave.",
				},
				{
					key: "aside",
					role: "user",
					content: "Why?",
					aside: { quote: "the slow ferries at noon" },
				},
			],
		});
		await page.goto(
			`/c/${conversationId}?q=ferries&hit=${messageIds.answer ?? ""}`,
		);
		const message = assistantMessages(page);
		await expect(message.locator("mark")).toHaveCount(1);
		await expect
			.poll(() =>
				page.evaluate(() => CSS.highlights.get("search-match")?.size ?? 0),
			)
			.toBe(4);
		await dragSelect(page, message, "rainy season", "wait for");
		await shot("", {
			around: [userMessages(page), message],
			zoom: true,
		});
	},
);

scene(
	"narrow-header",
	{
		checks: [
			"The title and the icons of the table of contents, the generations and the menu are on one line, without overlaps.",
			"The search chip with its clear button is whole on the line below, starting where the first line does.",
			"Enough of the title is left to recognize the conversation, also after a project's name.",
			"The chip shows the search, or as much of a long one as fits, cut off with an ellipsis.",
		],
		views: ["light-narrow", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const project = await createProject(api, "East African coast survey");
		const shoot = async (
			name: string,
			title: string,
			query: string,
			projectId?: string,
		) => {
			const { id } = await createConversation(api, { title, projectId });
			await page.goto(`/c/${id}?q=${encodeURIComponent(query)}`);
			await expect(
				page.getByRole("button", { name: "Clear search" }),
			).toBeVisible();
			if (projectId !== undefined) {
				await expect(
					mainThread(page).getByRole("link", { name: project.name }),
				).toBeVisible();
			}
			await shot(name, {
				around: [mainThread(page).locator("header")],
				margin: 0,
			});
		};
		const query = "ferries in the rainy season";
		await shoot("", LONG_TITLE, query);
		await shoot("in-project", LONG_TITLE, query, project.id);
		await shoot(
			"long-search",
			"雨季のダルエスサラームとザンジバルのあいだの連絡船の運航について",
			"ダルエスサラームとザンジバルのあいだの連絡船の運航時刻と車の料金",
			project.id,
		);
	},
);

scene(
	"wide-header",
	{
		checks: [
			"The search chip is on the line of the title, before the buttons, fully rounded and with a thin border, and has the icon of a magnifying glass, Search: with the words, and a round clear button.",
			"In `long`, the search is cut off with an ellipsis before the clear button, and most of the line is left to the title.",
			"In `tooltip`, Clear search is shown beside the button and does not cover it.",
		],
		views: ["light-wide", "dark-wide"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createConversation(api, { title: LONG_TITLE });
		const header = mainThread(page).locator("header");
		const clear = header.getByRole("button", { name: "Clear search" });
		for (const [name, query] of [
			["", "ferries"],
			[
				"long",
				"ferries between Dar es Salaam and Zanzibar in the rainy season",
			],
		] as const) {
			await page.goto(`/c/${id}?q=${encodeURIComponent(query)}`);
			await expect(clear).toBeVisible();
			await shot(name, { around: [header], margin: 0 });
		}
		await clear.hover();
		const tooltip = page.locator("[data-slot=tooltip-content]");
		await expect(tooltip).toBeVisible();
		await shot("tooltip", { around: [clear, tooltip], margin: 60, zoom: true });
	},
);

scene(
	"header-beside-aside",
	{
		checks: [
			"In the header of the main thread, the project's name, the title and the buttons are on one line, the line telling where it was imported from is below it, and the search chip is whole below that.",
			"The header ends above the first message, which it does not cover.",
		],
		views: ["light-wide"],
	},
	async ({ api, page, shot }) => {
		const project = await createProject(api, "East African coast survey");
		const { conversationId, messageIds } = await importConversation(api, {
			title: LONG_TITLE,
			projectId: project.id,
			activeLeafKey: "answer",
			messages: [
				{ key: "question", role: "user", content: "When do they leave?" },
				{
					key: "answer",
					role: "assistant",
					content: "The slow ferries leave at noon.",
				},
				{
					key: "aside",
					role: "user",
					content: "Why?",
					aside: { quote: "at noon" },
				},
			],
		});
		await page.goto(
			`/c/${conversationId}?q=ferries+in+the+rainy+season&aside=${messageIds.aside ?? ""}`,
		);
		await expect(asidePane(page)).toBeVisible();
		await expect(
			mainThread(page).getByRole("link", { name: project.name }),
		).toBeVisible();
		await shot();
	},
);
