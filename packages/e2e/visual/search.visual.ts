import { createProject, importConversation } from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { dragSelect } from "../src/selection.ts";
import { asidePane, assistantMessages, mainThread } from "../src/ui.ts";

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
			around: [
				mainThread(page).getByRole("article", { name: "User message" }),
				message,
			],
			zoom: true,
		});
	},
);

scene(
	"narrow-header",
	{
		checks: [
			"The title, the table of contents button and the Generations icon are on one line, without overlaps.",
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
			const { conversationId } = await importConversation(api, {
				title,
				projectId,
				messages: [{ key: "question", role: "user", content: "The ferries?" }],
			});
			await page.goto(`/c/${conversationId}?q=${encodeURIComponent(query)}`);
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
		await shoot("in-project", `${LONG_TITLE} (2)`, query, project.id);
		await shoot(
			"long-search",
			"雨季のダルエスサラームとザンジバルのあいだの連絡船の運航について",
			"ダルエスサラームとザンジバルのあいだの連絡船の運航時刻と車の料金",
			project.id,
		);
	},
);

scene(
	"header-beside-aside",
	{
		checks: [
			"In the header of the main thread, the project's name, the title and the buttons are on one line, and the search chip is whole on the line below.",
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
