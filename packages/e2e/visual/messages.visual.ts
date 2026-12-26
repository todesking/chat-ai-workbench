import type { ContentPart } from "@caw/shared";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { pngBytes } from "../src/png.ts";
import { scene } from "../src/scene.ts";
import {
	assistantMessages,
	composer,
	mainThread,
	messageBox,
	userMessages,
} from "../src/ui.ts";

const LONG_NAME =
	"2026-12-01-interview-transcripts-with-the-harbour-master-final-version.md";

const CHATGPT_ID = "68f1a2b3-c4d5-8001-9e6f-0123456789ab";

// Concentric circles in a black frame, which show whether the picture is cut
// or stretched.
function picture(width: number, height: number) {
	return pngBytes(width, height, (x, y) => {
		const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
		if (edge < 12) return 0;
		const distance = Math.hypot(x - width / 2, y - height / 2);
		return Math.floor(distance / 40) % 2 === 0 ? 0xe0 : 0x70;
	});
}

const FILES = [
	{ name: "harbour.png", mimeType: "image/png", buffer: picture(640, 400) },
	{
		name: "a-tall-screenshot-of-the-timetable-of-the-ferries.png",
		mimeType: "image/png",
		buffer: picture(300, 1200),
	},
	{ name: LONG_NAME, mimeType: "text/markdown", buffer: Buffer.from("# Hi") },
	{
		name: "港の管理人への聞き取り調査の書き起こしと当日の時刻表の写しをまとめた最終版の資料.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("Hi"),
	},
	{
		name: "timetable.pdf",
		mimeType: "application/pdf",
		buffer: Buffer.from("%PDF-1.4"),
	},
];

scene(
	"attachments",
	{
		checks: [
			"Before sending, each file is a chip over the text box with a small picture (cut to a square) or a file icon, its name, cut off when long, and a remove button; the chips wrap within the composer.",
			"In the sent message the images are shown whole in their proportions, not higher than about a quarter of the screen, and the other files as chips with an icon and their names, all above the text and at the right.",
			"No name or picture is outside the message's column.",
		],
	},
	async ({ page, shot }) => {
		await page.goto("/");
		await composer(page).getByLabel("Files to attach").setInputFiles(FILES);
		const pending = composer(page)
			.getByRole("list", { name: "Attachments to send" })
			.getByRole("listitem");
		await expect(pending).toHaveCount(5);
		await expect(page.locator("[aria-label=Uploading]")).toHaveCount(0);
		await messageBox(page).fill("What do these say?");
		await shot("composer", { around: [composer(page)] });
		await composer(page).getByRole("button", { name: "Send" }).click();
		await expect(assistantMessages(page)).toContainText("Fake reply");
		await expect(userMessages(page).getByRole("img")).toHaveCount(2);
		await shot("message", { of: userMessages(page) });
	},
);

function cite(...ids: string[]): string {
	return `\ue200cite\ue202${ids.join("\ue202")}\ue201`;
}

const SOURCES: ContentPart[] = [
	{
		type: "source",
		sourceId: "turn0search0",
		url: "https://www.ferries.example.com/",
		title: "Ferries",
		snippet: "The timetable of the ferries.",
		attribution: "Ferries",
		publishedAt: Date.UTC(2026, 10, 3),
	},
	{
		type: "source",
		sourceId: "turn0search1",
		url: "https://archive.example.org/journals/2026/11/03/the-tides-of-the-zanzibar-channel-and-their-effect-on-the-timetables-of-small-ferries?session=0123456789abcdef&lang=en",
		title:
			"The tides of the Zanzibar Channel and their effect on the timetables of small ferries: a survey of twenty years",
		snippet:
			"This survey follows the departures of the small ferries over twenty years and compares them with the tides, the winds and the seasons. It finds that the departures at noon are late more often than those in the morning, and that the rainy season makes no difference for the larger ships.",
	},
	...Array.from(
		{ length: 8 },
		(_, i): ContentPart => ({
			type: "source",
			sourceId: `turn1search${i}`,
			url: `https://site${i}.example.net/ferries`,
			title: `Page ${i + 1} about ferries`,
		}),
	),
];

const MANY = cite(
	"turn0search1",
	...Array.from({ length: 8 }, (_, i) => `turn1search${i}`),
	"turn9search9",
);

const CITED_REPLY = [
	`## The timetable ${cite("turn0search0")}`,
	`The ferries leave at seven in the morning.${cite("turn0search0")} The ones at noon wait for the tide more often than the others do,${MANY} and nobody knows why.${cite("turn8search1", "turn8view2")}`,
	`- The larger ships take cars.${cite("turn1search0")}`,
	`- The smaller ones do not.${cite("turn1search1")}`,
].join("\n\n");

scene(
	"citations",
	{
		checks: [
			"The citations are chips of about the height of the text, named after their sources, with +N for the others, and the lines of the text keep their distance.",
			"The chip in the heading is small and level with the heading's text, and the chips in the aside's mark are readable on it, the mark going on around them.",
			"The chip without a source is less prominent than the others (a dashed border, muted text).",
			"The open list shows each source with its title as a link, the site with the date, the URL and a text, and the sources not found at the end.",
			"The long title, URL and text wrap within the list, and a list longer than the screen can be scrolled rather than being cut off by the screen's edge.",
		],
	},
	async ({ api, page, shot }) => {
		const { conversationId } = await importConversation(api, {
			title: "Citations",
			activeLeafKey: "answer",
			messages: [
				{ key: "question", role: "user", content: "When do they leave?" },
				{
					key: "answer",
					role: "assistant",
					model: "gpt-5.5",
					content: [{ type: "text", text: CITED_REPLY }, ...SOURCES],
				},
				{
					key: "aside",
					role: "user",
					content: "Really?",
					aside: {
						quote: `in the morning.${cite("turn0search0")} The ones at noon`,
					},
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		const message = assistantMessages(page);
		await expect(message.locator("mark").first()).toBeVisible();
		await shot("", { of: message, zoom: true });
		await message.getByRole("button", { name: /\+9$/ }).click();
		await expect(page.getByRole("list", { name: "Sources" })).toBeVisible();
		await shot("sources");
		await page
			.getByRole("list", { name: "Sources" })
			.getByText("turn9search9")
			.scrollIntoViewIfNeeded();
		await shot("sources-end");
	},
);

async function storeImage(api: ApiClient): Promise<ContentPart> {
	const name = "harbour.png";
	const file = new File([picture(320, 200)], name, { type: "image/png" });
	const { hash } = await parseResponse(api.api.blobs.$post({ form: { file } }));
	return {
		type: "file",
		blobHash: hash,
		mediaType: "image/png",
		filename: name,
	};
}

scene(
	"imported",
	{
		checks: [
			"Below the title a small muted line tells that the conversation was imported from ChatGPT, with its ID there, cut off with an ellipsis where the thread is narrow.",
			"The question shows its picture above its text, and its version (2/2).",
			"The reply shows its thinking folded in a box above the text, a citation chip in the text, and in its last row the model with imported and the date and time, and its version (1/2).",
			"The question and the reply show the date they are from (May 10, 2024), not today's.",
			"The conversation is in the sidebar under the date it is from.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { conversationId } = await importConversation(api, {
			title: "An imported conversation",
			at: new Date(2024, 4, 10, 12).getTime(),
			source: { service: "chatgpt", id: CHATGPT_ID },
			activeLeafKey: "answer",
			messages: [
				{ key: "first", role: "user", content: "Where is this?" },
				{
					key: "question",
					parentKey: null,
					role: "user",
					content: [
						await storeImage(api),
						{ type: "text", text: "Where is this harbour?" },
					],
				},
				{
					key: "answer",
					role: "assistant",
					model: "gpt-4o",
					content: [
						{ type: "reasoning", text: "The picture shows a gray sea." },
						{
							type: "text",
							text: `It is the harbour of Zanzibar.${cite("turn0search0")}`,
						},
						...SOURCES.slice(0, 1),
					],
				},
				{
					key: "answer2",
					parentKey: "question",
					role: "assistant",
					model: "o3",
					content: "I cannot tell.",
				},
			],
		});
		await page.goto(`/c/${conversationId}`);
		await expect(assistantMessages(page)).toContainText("Zanzibar");
		await expect(userMessages(page).getByRole("img")).toBeVisible();
		await shot();
	},
);

scene(
	"imported-header",
	{
		checks: [
			"Below the project's name and the title, and starting where they do, a small muted line reads Imported from ChatGPT and the ID, cut off with an ellipsis where it does not fit.",
			"The title, the buttons and the project's name are on one line; the line of the source is close below it and does not touch it.",
			"With a search, its chip is on the line of the title where the thread is wide, and whole below the line of the source where it is narrow.",
		],
	},
	async ({ api, page, shot }) => {
		const project = await createProject(api, "Coast survey");
		const { conversationId } = await importConversation(api, {
			title: "An imported conversation about the harbours",
			projectId: project.id,
			source: { service: "chatgpt", id: CHATGPT_ID },
			messages: [
				{ key: "question", role: "user", content: "Which harbours?" },
				{ key: "answer", role: "assistant", content: "Zanzibar and Tanga." },
			],
		});
		const header = mainThread(page).locator("header");
		for (const [name, search] of [
			["", ""],
			["from-search", "?q=harbours"],
		] as const) {
			await page.goto(`/c/${conversationId}${search}`);
			await expect(
				header.getByRole("link", { name: project.name }),
			).toBeVisible();
			await expect(assistantMessages(page)).toContainText("Zanzibar");
			await shot(name, {
				around: [header, userMessages(page)],
				margin: 0,
			});
		}
	},
);
