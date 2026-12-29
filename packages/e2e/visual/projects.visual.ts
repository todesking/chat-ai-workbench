import { pdfBytes } from "@caw/core/testing";
import type { Config } from "@caw/shared";
import type { Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createProject,
	importConversation,
} from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { scene } from "../src/scene.ts";
import { e2eConfig } from "../src/server.ts";
import { projectsSection } from "../src/ui.ts";

const LONG_PROJECT =
	"Field notes and source documents of the East African coast survey";
const LONG_TITLE =
	"How do the ferries between Dar es Salaam and Zanzibar run in the rainy season?";
const LONG_FILE =
	"2026-12-01-interview-transcripts-with-the-harbour-master-final-version.md";

const INSTRUCTIONS = `# East African coast survey

Answer in **short** sentences, and cite the _documents_ the answer is based on.

- Give times as local time, never as \`UTC\`
- See [the timetable](https://example.com/ferries/timetable/of/the/rainy/season)

## 用語

港や航路の名前は、報告書の表記に揃える。初めて出てきた\`略語\`には、**正式な名前**を添える。

\`\`\`json
{ "port": "Zanzibar", "ferries": 4 }
\`\`\`

> The interviews are not to be quoted by name.

`;

const SAVE_ERROR = {
	status: 500,
	json: {
		error: {
			code: "internal_error",
			message: "The database could not be written: disk I/O error",
		},
	},
};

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

// Makes saving never end; held as a request, it would keep the page from
// settling.
async function neverSave(page: Page) {
	await page.addInitScript(() => {
		const { fetch } = window;
		window.fetch = (input, init) =>
			init?.method === "PATCH"
				? new Promise<Response>(() => {})
				: fetch(input, init);
	});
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
			"The menu with Delete… in red is under its button, whole, on one line and within the screen.",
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
		const menu = page.getByRole("menu");
		await expect(menu).toBeVisible();
		await shot("menu", { around: [menu], margin: 120 });
		await page.getByRole("menuitem", { name: "Delete…" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("moved to the trash");
		await shot("delete", { around: [dialog] });
	},
);

scene(
	"heading",
	{
		checks: [
			"A muted folder icon is before the project's name, level with its first line, also where the name wraps; the further lines start where the first one does.",
			"Settings (a gear) and the menu (three dots) are icons without a border, as those of a conversation's header, close together at the right on the name's first line.",
			"The tooltip Settings is beside its button and does not cover it.",
			"The project in the trash has the same icon and name, without the buttons.",
		],
	},
	async ({ api, page, shot }) => {
		const heading = page.getByRole("main").getByRole("heading", { level: 1 });
		const settings = page
			.getByRole("main")
			.getByRole("button", { name: "Settings", exact: true });
		const preset = page.getByRole("button", { name: "Preset" });
		const { id: shortId } = await createProject(api, "Survey");
		await page.goto(`/p/${shortId}`);
		await expect(preset).toBeVisible();
		await shot("short");
		const { id } = await createProject(
			api,
			`${LONG_PROJECT}, with the interviews of the harbour masters`,
		);
		await page.goto(`/p/${id}`);
		await expect(preset).toBeVisible();
		await shot("long");
		await settings.hover();
		await expect(page.locator("[data-slot=tooltip-content]")).toBeVisible();
		await shot("tooltip", { around: [heading, settings], margin: 48 });
		await api.api.projects[":id"].$delete({ param: { id } });
		await page.reload();
		await expect(page.getByRole("button", { name: "Restore" })).toBeVisible();
		await shot("trashed");
	},
);

scene(
	"system-prompt",
	{
		checks: [
			"The three tabs are on one row within the page, with System Prompt highlighted.",
			"The empty box is as wide as the page and several lines high, with its label above, the description under it, and Save, dimmed, under that.",
			"The long instructions fill a box of limited height, without running over the description under it; Unsaved changes is beside Save, which is not dimmed.",
			"The question about unsaved changes tells of the instructions, and its texts and buttons are within the dialog.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, "Survey");
		await page.goto(`/p/${id}?tab=system-prompt`);
		const instructions = page.getByLabel("Instructions");
		await expect(instructions).toHaveValue("");
		await expect(page.getByRole("button", { name: "Preset" })).toBeVisible();
		await shot("empty");
		await instructions.fill(
			"Answer in short sentences, and cite the documents the answer is based on by their names.\n\n- Give times as local time.\n".repeat(
				12,
			),
		);
		const save = page.getByRole("button", { name: "Save", exact: true });
		await expect(save).toBeEnabled();
		await save.scrollIntoViewIfNeeded();
		await shot("long");
		await page.getByRole("tab", { name: "Chats" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toBeVisible();
		await shot("unsaved", { around: [dialog] });
	},
);

scene(
	"instructions-in-colors",
	{
		checks: [
			"Headings, bullets, inline code and the quote are in colors of their own, readable on the background, and ordinary text has the color of the project's name.",
			"All of the text has the same size and weight, and no letter is doubled, blurred or cut off but at the box's edges.",
			"In scrolled the box starts in the middle of the text, which stays within its border and clear of it at the sides.",
			"In selected the selection covers whole lines exactly, and the text in it is readable and keeps its colors; the box has a focus ring.",
		],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, "Survey");
		await page.goto(`/p/${id}?tab=system-prompt`);
		const instructions = page.getByLabel("Instructions");
		await instructions.fill(INSTRUCTIONS.repeat(2));
		await instructions.blur();
		await expect(
			page.locator("[data-slot=textarea-layer] span").first(),
		).toBeVisible();
		await instructions.scrollIntoViewIfNeeded();
		await instructions.evaluate((element) => {
			element.scrollTop = 0;
		});
		await shot("top");
		await instructions.evaluate((element) => {
			element.scrollTop = 190;
		});
		await shot("scrolled", { around: [instructions], zoom: true });
		await instructions.evaluate((element: HTMLTextAreaElement) => {
			element.focus();
			element.setSelectionRange(
				element.value.indexOf("- Give"),
				element.value.indexOf("> The"),
			);
			element.scrollTop = 60;
		});
		await shot("selected", { around: [instructions], zoom: true });
	},
);

scene(
	"leaving-while-saving",
	{
		checks: [
			"The question tells that the changes to the instructions are still being saved.",
			"Discard changes is dimmed, while Keep editing is not.",
			"The texts and the buttons are within the dialog, and neither button's label is cut off.",
		],
	},
	async ({ api, page, shot }) => {
		await neverSave(page);
		const { id } = await createProject(api, "Survey");
		await page.goto(`/p/${id}?tab=system-prompt`);
		await page.getByLabel("Instructions").fill("Answer in short sentences.");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await page.getByRole("tab", { name: "Chats" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("are still being saved");
		await shot("", { around: [dialog] });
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
			"While saving, the button is dimmed and reads Saving…, on one line without other letters showing through.",
			"The title, the link back, the buttons and the fields are at the same places before and while saving.",
			"The text document has a Type field reading Text under Name, as wide and high as it, with its arrow at the right end and even space around it; the line under it tells the length without the type.",
			"The PDF has no Type field, and the line under Name tells that it is a PDF.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		await neverSave(page);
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
				page.getByText(/\d chars/),
			];
			await shot(kind, { around });
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await expect(
				page.getByRole("button", { name: "Saving…", exact: true }),
			).toBeVisible();
			await shot(`${kind}-saving`, { around });
		}
	},
);

scene(
	"document-without-name",
	{
		checks: [
			"With the name just cleared, its field is not red, and Save is not dimmed.",
			"After Save, Required is in red under the field, whose border is red, clear of the label of the Type field below, which is not red.",
			"The Type field and the text field are as wide as the name field, with their labels aligned at the left.",
			"The open list of types is within the screen, with Markdown and Text readable and Text marked as chosen.",
		],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, "Survey");
		const file = new File(["Ferries"], "Interviews", { type: "text/plain" });
		const document = await upload(api, id, file);
		await page.goto(`/p/${id}/documents/${document.id}`);
		await page.getByRole("textbox", { name: "Name" }).fill("");
		await shot("cleared");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Required")).toBeVisible();
		await shot("saved");
		await page.getByRole("combobox", { name: "Type" }).click();
		await expect(page.getByRole("option", { name: "Markdown" })).toBeVisible();
		await shot("types");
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
				json: { name: LONG_PROJECT, presetId: "gone" },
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

scene(
	"settings-save-failed",
	{
		checks: [
			"The dialog has the name and the preset only, and its description tells of nothing else.",
			"The error is in red between the fields and the buttons, not cut off and not touching them.",
			"The buttons' row reaches the dialog's bottom and side borders, without a gap.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, LONG_PROJECT);
		await page.route("**/api/projects/*", (route) =>
			route.request().method() === "PATCH"
				? route.fulfill(SAVE_ERROR)
				: route.fallback(),
		);
		await page.goto(`/p/${id}`);
		await page
			.getByRole("main")
			.getByRole("button", { name: "Settings", exact: true })
			.click();
		const dialog = page.getByRole("dialog", { name: "Project settings" });
		await dialog.getByRole("button", { name: "Save" }).click();
		await expect(dialog.getByRole("alert")).toBeVisible();
		await shot("", { around: [dialog] });
	},
);

scene(
	"delete-failed",
	{
		checks: [
			"The error is in red between the text and the buttons, in the size of the text, not cut off and not touching either.",
			"Cancel and Delete project, which is red, are whole and within the dialog.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot }) => {
		const { id } = await createProject(api, LONG_PROJECT);
		await page.route("**/api/projects/*", (route) =>
			route.request().method() === "DELETE"
				? route.fulfill(SAVE_ERROR)
				: route.fallback(),
		);
		await page.goto(`/p/${id}`);
		await page.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Delete…" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("button", { name: "Delete project" }).click();
		await expect(dialog.getByRole("alert")).toBeVisible();
		await shot("", { around: [dialog] });
	},
);

scene(
	"new-dialogs",
	{
		checks: [
			"The title, the text, the field and the buttons are within the dialog, with even space between them.",
			"Required is in red under the field, whose border is red.",
			"The error of a failed creation is in red between the field and the buttons.",
			"The buttons' row reaches the dialog's bottom and side borders, without a gap; the buttons are at its right on the wide screen, and as wide as the row on the narrow one.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async ({ api, page, shot, view }) => {
		const { id } = await createProject(api, "Survey");
		await page.route("**/api/projects/*/documents", (route) =>
			route.request().method() === "POST"
				? route.fulfill(SAVE_ERROR)
				: route.fallback(),
		);
		await page.goto(`/p/${id}?tab=documents`);
		await page.getByRole("button", { name: "New text document" }).click();
		const document = page.getByRole("dialog", { name: "New text document" });
		await document.getByRole("button", { name: "Create" }).click();
		await expect(document.getByText("Required")).toBeVisible();
		await shot("document", { around: [document] });
		await document.getByLabel("Name").fill("Interviews");
		await document.getByRole("button", { name: "Create" }).click();
		await expect(document.getByRole("alert")).toBeVisible();
		await shot("document-failed", { around: [document] });
		await document.getByRole("button", { name: "Cancel" }).click();
		await page.getByRole("button", { name: "Discard changes" }).click();
		await expect(page.getByRole("dialog")).toHaveCount(0);

		if (view.endsWith("narrow")) {
			await page.getByRole("button", { name: "Open sidebar" }).click();
		}
		await projectsSection(page)
			.getByRole("button", { name: "New project" })
			.click();
		const project = page.getByRole("dialog", { name: "New project" });
		await expect(project).toBeVisible();
		await shot("project", { around: [project] });
	},
);
