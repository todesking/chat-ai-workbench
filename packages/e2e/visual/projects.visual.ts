import { pdfBytes } from "@caw/core/testing";
import type { Config } from "@caw/shared";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { e2eConfig } from "../src/server.ts";

const LONG_PROJECT =
	"Field notes and source documents of the East African coast survey";
const LONG_TITLE =
	"How do the ferries between Dar es Salaam and Zanzibar run in the rainy season?";
const LONG_FILE =
	"2026-12-01-interview-transcripts-with-the-harbour-master-final-version.md";

const PDF_LINES = [
	"東アフリカ沿岸調査 報告書",
	"第1章 港と航路",
	"ザンジバルとダルエスサラームを結ぶ船は一日に四便ある。",
	"雨季には風が強く、欠航が増える。",
];

async function upload(api: ApiClient, projectId: string, file: File) {
	return parseResponse(
		api.api.projects[":id"].documents.upload.$post({
			param: { id: projectId },
			form: { file },
		}),
	);
}

function pdf(name: string, pages: string[][]): File {
	return new File([pdfBytes({ pages, font: "japanese" })], name, {
		type: "application/pdf",
	});
}

scene(
	"page",
	{
		checks: [
			"The project's name, Settings and the menu, the composer, the tabs and the list are in this order without overlaps, and the tab shown is highlighted.",
			"The long name is cut off or wraps clear of the buttons.",
			"The conversations' titles are at the left, cut off with an ellipsis before the muted dates at the right.",
			"The confirmation of deleting the project tells that it goes to the trash with its documents and conversations and can be restored; the long name does not run under the close button.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, LONG_PROJECT);
		for (const title of [LONG_TITLE, "Short title", "Tides"]) {
			await importConversation(api, {
				title,
				projectId: id,
				messages: [{ key: "question", role: "user", content: "Question" }],
			});
		}
		await page.goto(`/p/${id}`);
		await expect(
			page
				.getByRole("list", { name: "Project conversations" })
				.getByRole("listitem"),
		).toHaveCount(3);
		await expect(page.getByRole("button", { name: "Preset" })).toBeVisible();
		await shot();
		await page.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Delete project" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("moved to the trash");
		await shot("delete", { around: [dialog] });
	},
);

scene(
	"documents",
	{
		checks: [
			"The buttons are above the table, and the columns of the table are aligned with their headings.",
			"Long file names are cut off with an ellipsis within their column.",
			"The PDF without text is marked in another color, and a note under the table explains it.",
			"On the narrow screen the page itself is not wider than the screen, and the table can be scrolled to the delete buttons.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot, view }) => {
		const { id } = await createProject(api, "Survey");
		await upload(
			api,
			id,
			new File(["# Interviews\n\nLong ago."], LONG_FILE, {
				type: "text/markdown",
			}),
		);
		await upload(api, id, pdf("報告書.pdf", [PDF_LINES]));
		await upload(api, id, pdf("scan.pdf", [[]]));
		await page.goto(`/p/${id}?tab=documents`);
		const table = page.getByRole("table", { name: "Documents" });
		await expect(table.getByRole("link")).toHaveCount(3);
		await shot();
		if (view.endsWith("wide")) return;
		await table
			.getByRole("button", { name: /^Delete/ })
			.first()
			.scrollIntoViewIfNeeded();
		await shot("scrolled", { around: [table] });
	},
);

scene(
	"pdf-document",
	{
		checks: [
			"The document's name, the link back, Open original file and Save are clear of each other.",
			"On the narrow screen the name and the link back have the width of the page, with the buttons on a row under them.",
			"The extracted Japanese text is shown line by line, readable, in a box told apart from an editable one.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, LONG_PROJECT);
		const document = await upload(
			api,
			id,
			pdf("東アフリカ沿岸調査-報告書-2026年版-最終稿.pdf", [
				PDF_LINES,
				["第2章 聞き取り", "港長によれば、車を載せられる船は一隻だけである。"],
			]),
		);
		await page.goto(`/p/${id}/documents/${document.id}`);
		await expect(page.getByLabel("Extracted text")).toHaveValue(/第2章/);
		await shot();
	},
);

scene(
	"document-saving",
	{
		checks: [
			"Save is centered in its button, whose padding does not look out of place next to the title and Open original file.",
			"While saving, the button is dimmed and reads Saving..., on one line without other letters showing through.",
			"The title, the link back, the buttons and the name field are at the same places before and while saving.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		// A save that never ends; held as a request, it would keep the page from
		// settling.
		await page.addInitScript(() => {
			const { fetch } = window;
			window.fetch = (input, init) =>
				init?.method === "PATCH"
					? new Promise<Response>(() => {})
					: fetch(input, init);
		});
		const { id } = await createProject(api, LONG_PROJECT);
		const name =
			"Interviews with the harbour master about the ferries of the coast";
		for (const [kind, file] of [
			["text", new File(["Ferries"], name, { type: "text/plain" })],
			["pdf", pdf(name, [PDF_LINES])],
		] as const) {
			const document = await upload(api, id, file);
			await page.goto(`/p/${id}/documents/${document.id}`);
			const input = page.getByRole("textbox", { name: "Name" });
			await input.fill("Interviews");
			const around = [
				page.getByRole("heading", { level: 1, name }),
				page.getByRole("link", { name: `Back to ${LONG_PROJECT}` }),
				page.locator("button[type=submit]"),
				input,
			];
			await shot(kind, { around });
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await expect(
				page.getByRole("button", { name: "Saving...", exact: true }),
			).toBeVisible();
			await shot(`${kind}-saving`, { around });
		}
	},
);

function twoPresetsConfig(llmURL: string): Config {
	const config = e2eConfig(llmURL);
	return {
		...config,
		presets: config.presets.flatMap((preset) => [
			preset,
			{ ...preset, id: "gone", name: "Gone" },
		]),
	};
}

scene(
	"settings-deleted-preset",
	{
		checks: [
			"The preset field shows Deleted preset in a red border, with a red text under it telling that the preset does not exist.",
			"The fields, their labels and the buttons are within the dialog.",
		],
		views: ["light-wide", "dark-narrow"],
		config: twoPresetsConfig,
	},
	async ({ api, page, shot }) => {
		const { id } = await parseResponse(
			api.api.projects.$post({
				json: {
					name: LONG_PROJECT,
					presetId: "gone",
					instructions: "Answer in short sentences.\nCite the documents.",
				},
			}),
		);
		await api.api.presets[":id"].$delete({ param: { id: "gone" } });
		await page.goto(`/p/${id}`);
		await page
			.getByRole("main")
			.getByRole("button", { name: "Settings", exact: true })
			.click();
		const dialog = page.getByRole("dialog", { name: "Project settings" });
		await expect(dialog.getByText("This preset does not exist")).toBeVisible();
		await shot("", { around: [dialog] });
	},
);
