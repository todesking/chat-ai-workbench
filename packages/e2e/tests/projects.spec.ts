import { pdfBytes } from "@caw/core/testing";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	createConversation,
	createProject,
	getConversation,
} from "../src/api.ts";
import type { LlmRequest } from "../src/fake-llm.ts";
import { expect, restartTest, test, useServerConfig } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { nextFrames } from "../src/selection.ts";
import { e2eConfig, PROVIDER } from "../src/server.ts";
import {
	animationsFinished,
	assistantMessages,
	chooseConversationAction,
	chooseProjectAction,
	closeMenusSlowly,
	composer,
	deleteOpenProject,
	mainThread,
	messageBox,
	openGenerationDetails,
	projectsSection,
	send,
	sidebar,
	trashConversations,
	trashProjects,
} from "../src/ui.ts";

const PROJECT_MODEL = "garden-model";

useServerConfig((llmURL) => {
	const config = e2eConfig(llmURL);
	return {
		...config,
		presets: [
			...(config.presets ?? []),
			{
				id: "garden",
				name: "Garden preset",
				settings: {
					provider: PROVIDER,
					model: PROJECT_MODEL,
					system: "You are helpful.",
				},
			},
		],
	};
});

function systemPrompt(request: LlmRequest | undefined): string | undefined {
	const messages = request?.body.messages;
	if (!Array.isArray(messages)) return undefined;
	for (const message of messages) {
		if (
			typeof message === "object" &&
			message !== null &&
			"role" in message &&
			message.role === "system" &&
			"content" in message &&
			typeof message.content === "string"
		) {
			return message.content;
		}
	}
	return undefined;
}

test("creates a project, chats in it, moves conversations and deletes it", async ({
	page,
	api,
	llm,
}) => {
	const loose = await createConversation(api, { title: "Loose chat" });
	await page.goto("/");

	// Create the project.
	await projectsSection(page)
		.getByRole("button", { name: "New project" })
		.click();
	const create = page.getByRole("dialog", { name: "New project" });
	await create.getByRole("textbox", { name: "Name" }).fill("Garden");
	await create.getByRole("button", { name: "Create" }).click();
	await expect(page).toHaveURL(/\/p\/[^/]+$/);
	const projectId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
	const projectLink = projectsSection(page).getByRole("link", {
		name: "Garden",
	});
	await expect(projectLink).toHaveAttribute("aria-current", "page");

	// Set its preset and instructions.
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Project settings" });
	await settings.getByRole("combobox", { name: "Preset" }).click();
	await page.getByRole("option", { name: "Garden preset" }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(settings).toBeHidden();
	await expect(
		composer(page).getByRole("button", { name: "Preset", exact: true }),
	).toHaveText(/Garden preset/);
	await page.getByRole("tab", { name: "System Prompt" }).click();
	await expect(page).toHaveURL(/\?tab=system-prompt$/);
	await page
		.getByRole("textbox", { name: "Instructions" })
		.fill("Answer like a gardener.");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByText("Unsaved changes")).toHaveCount(0);

	// A chat started on the project page is in the project and gets its
	// instructions.
	llm.reply("Cut just above a bud.");
	await send(page, "How do I prune roses?");
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	const conversationId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	await expect(assistantMessages(page)).toContainText("Cut just above a bud.");
	expect((await getConversation(api, conversationId)).projectId).toBe(
		projectId,
	);
	const request = llm.requestsOf("reply").at(-1);
	expect(request?.body.model).toBe(PROJECT_MODEL);
	const system = systemPrompt(request);
	expect(system).toContain("You are helpful.");
	expect(system).toContain("Answer like a gardener.");
	await expect(
		mainThread(page).getByRole("link", { name: "Garden" }),
	).toHaveAttribute("href", `/p/${projectId}`);
	await expect(projectLink).toHaveAttribute("aria-current", "location");
	await expect(
		sidebar(page).getByRole("link", { name: /in project Garden$/ }),
	).toHaveCount(1);

	// Move an existing conversation into the project and out again.
	await chooseConversationAction(page, "Loose chat", "Move to project…");
	const move = page.getByRole("dialog", { name: "Move to project" });
	await move.getByRole("combobox", { name: "Search projects" }).fill("gar");
	await move.getByRole("option", { name: "Garden" }).click();
	await expect(move).toBeHidden();
	await expect(
		sidebar(page).getByRole("link", { name: "Loose chat in project Garden" }),
	).toBeVisible();
	await expect
		.poll(async () => (await getConversation(api, loose.id)).projectId)
		.toBe(projectId);

	await chooseConversationAction(page, "Loose chat", "Remove from project");
	await expect(
		sidebar(page).getByRole("link", { name: "Loose chat", exact: true }),
	).toBeVisible();
	expect((await getConversation(api, loose.id)).projectId).toBeNull();

	// The project page lists its conversation.
	await projectLink.click();
	const chats = page.getByRole("list", { name: "Project conversations" });
	await expect(chats.getByRole("link")).toHaveCount(1);

	// Deleting the project moves it to the trash with its conversation.
	await page.getByRole("button", { name: "Project actions" }).click();
	await page.getByRole("menuitem", { name: "Delete…" }).click();
	const confirm = page.getByRole("dialog", { name: 'Delete "Garden"?' });
	await expect(confirm).toContainText(
		"moved to the trash with its documents and 1 conversation",
	);
	await confirm.getByRole("button", { name: "Delete project" }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(projectLink).toHaveCount(0);
	await expect(
		sidebar(page).getByRole("link", { name: "Loose chat", exact: true }),
	).toBeVisible();
	await expect(sidebar(page).getByRole("link")).toHaveCount(1);
	const deleted = await getConversation(api, conversationId);
	expect(deleted.deletedAt).not.toBeNull();
	expect(deleted.projectId).toBe(projectId);

	// The conversation goes with its project, not on its own.
	await page.goto("/trash");
	await expect(
		trashProjects(page).getByRole("listitem", { name: "Garden" }),
	).toBeVisible();
	await expect(page.getByText("No deleted conversations.")).toBeVisible();
});

test("renames and deletes projects from the sidebar", async ({ page, api }) => {
	const { id } = await createProject(api, "Garden");
	await createProject(api, "Kitchen");
	const { id: chat } = await createConversation(api, {
		title: "Roses",
		projectId: id,
	});
	await page.goto(`/p/${id}`);
	const section = projectsSection(page);
	const button = (name: string) =>
		section.getByRole("button", { name: `Actions for ${name}` });
	const menu = page.locator("[data-slot=dropdown-menu-content]");
	await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();

	await chooseProjectAction(page, "Garden", "Rename…");
	const rename = page.getByRole("dialog", { name: "Rename project" });
	const input = rename.getByRole("textbox", { name: "Name" });
	await expect(input).toBeFocused();
	// Until it has closed, the menu would give the focus back itself.
	await expect(menu).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(rename).toHaveCount(0);
	await expect(button("Garden")).toBeFocused();

	await chooseProjectAction(page, "Garden", "Rename…");
	await expect(input).toBeFocused();
	// The name is selected, so that typing replaces it.
	await page.keyboard.type("Orchard");
	await page.keyboard.press("Enter");
	await expect(rename).toHaveCount(0);
	await expect(section.getByRole("link", { name: "Orchard" })).toBeVisible();
	await expect(section.getByRole("link", { name: "Garden" })).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Orchard" })).toBeVisible();
	await expect(
		sidebar(page).getByRole("link", { name: "Roses in project Orchard" }),
	).toBeVisible();
	await expect(button("Orchard")).toBeFocused();

	// Another project than the one shown.
	await chooseProjectAction(page, "Kitchen", "Delete…");
	const confirmKitchen = page.getByRole("dialog", {
		name: 'Delete "Kitchen"?',
	});
	await expect(menu).toHaveCount(0);
	await confirmKitchen.getByRole("button", { name: "Cancel" }).click();
	await expect(confirmKitchen).toHaveCount(0);
	await expect(button("Kitchen")).toBeFocused();
	await chooseProjectAction(page, "Kitchen", "Delete…");
	await confirmKitchen.getByRole("button", { name: "Delete project" }).click();
	await expect(confirmKitchen).toHaveCount(0);
	await expect(section.getByRole("link")).toHaveText(["Orchard"]);
	await expect(page.getByRole("heading", { name: "Orchard" })).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/p/${id}$`));

	// The project of the conversation shown.
	await sidebar(page)
		.getByRole("link", { name: /^Roses/ })
		.click();
	await expect(page).toHaveURL(new RegExp(`/c/${chat}$`));
	await expect(
		mainThread(page).getByRole("link", { name: "Orchard" }),
	).toBeVisible();
	await chooseProjectAction(page, "Orchard", "Delete…");
	const confirm = page.getByRole("dialog", { name: 'Delete "Orchard"?' });
	await expect(confirm).toContainText("with its documents and 1 conversation");
	await confirm.getByRole("button", { name: "Delete project" }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(confirm).toHaveCount(0);
	await expect(section.getByText("No projects yet")).toBeVisible();
	await expect(sidebar(page).getByRole("link")).toHaveCount(0);
});

test("cuts a project's long name off at the right end of its row in the sidebar", async ({
	page,
	api,
}) => {
	for (const name of [
		"Field notes and source documents of the East African coast survey",
		"Ferries".repeat(20),
	]) {
		await createProject(api, name);
	}
	await page.goto("/");
	const items = projectsSection(page).getByRole("listitem");
	await expect(items).toHaveCount(2);
	for (const item of await items.all()) {
		const name = item.getByRole("link").locator("span");
		await expect(name).toHaveCSS("text-overflow", "ellipsis");
		expect(await name.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
			true,
		);
		const [text, button, row] = await Promise.all(
			[name, item.getByRole("button"), item].map((l) => l.boundingBox()),
		);
		if (!text || !button || !row) throw new Error("Not visible");
		// The padding is that of the left side.
		expect(text.x + text.width).toBe(row.x + row.width - 8);
		expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width);
		expect(button.y).toBeGreaterThanOrEqual(row.y);
		expect(button.y + button.height).toBeLessThanOrEqual(row.y + row.height);
	}
});

test("restores a project from the trash and deletes it permanently", async ({
	page,
	api,
}) => {
	const project = await parseResponse(
		api.api.projects.$post({ json: { name: "Garden" } }),
	);
	await parseResponse(
		api.api.projects[":id"].documents.$post({
			param: { id: project.id },
			json: { name: "Notes", text: "Water in the morning." },
		}),
	);
	const chat = await createConversation(api, {
		title: "Rose chat",
		projectId: project.id,
	});
	const loose = await createConversation(api, { title: "Loose chat" });
	await api.api.conversations[":id"].$delete({ param: { id: loose.id } });
	const projectLink = projectsSection(page).getByRole("link", {
		name: "Garden",
	});
	const chatLink = sidebar(page).getByRole("link", {
		name: "Rose chat in project Garden",
	});

	// Deleting moves the project to the trash with its document and chat.
	await page.goto(`/p/${project.id}`);
	await expect(chatLink).toBeVisible();
	await deleteOpenProject(page);
	await expect(page).toHaveURL(/\/$/);
	await expect(projectLink).toHaveCount(0);
	await expect(chatLink).toHaveCount(0);

	await page.goto("/trash");
	const trashed = trashProjects(page).getByRole("listitem", {
		name: "Garden",
	});
	await expect(trashed).toContainText("1 conversation · 1 document");
	const conversations = trashConversations(page);
	await expect(
		conversations.getByRole("listitem", { name: "Loose chat" }),
	).toBeVisible();
	await expect(
		conversations.getByRole("listitem", { name: "Rose chat" }),
	).toHaveCount(0);

	// Restoring brings the project back with its chat.
	await trashed.getByRole("button", { name: "Restore" }).click();
	await expect(page.getByText('Project "Garden" restored')).toBeVisible();
	await expect(trashed).toHaveCount(0);
	await expect(projectLink).toBeVisible();
	await expect(chatLink).toBeVisible();
	const restored = await getConversation(api, chat.id);
	expect(restored.deletedAt).toBeNull();
	expect(restored.projectId).toBe(project.id);

	// Deleting it again and then permanently removes the chat too.
	await projectLink.click();
	await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
	await deleteOpenProject(page);
	await expect(page).toHaveURL(/\/$/);
	await page.goto("/trash");
	await trashed.getByRole("button", { name: "Delete permanently" }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Garden");
	await expect(dialog).toContainText("its 1 document and 1 conversation");
	await expect(dialog).toContainText("cannot be undone");
	await dialog.getByRole("button", { name: "Delete permanently" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText("Project deleted permanently")).toBeVisible();
	await expect(trashed).toHaveCount(0);
	await expect(
		conversations.getByRole("listitem", { name: "Loose chat" }),
	).toBeVisible();
	const gone = await api.api.conversations[":id"].$get({
		param: { id: chat.id },
	});
	expect(gone.status).toBe(404);
	const projectGone = await api.api.projects[":id"].$get({
		param: { id: project.id },
	});
	expect(projectGone.status).toBe(404);
});

test("edits and uploads documents that chats in the project read", async ({
	page,
	api,
	llm,
}) => {
	const project = await parseResponse(
		api.api.projects.$post({ json: { name: "Garden" } }),
	);
	await page.goto(`/p/${project.id}`);
	await page.getByRole("tab", { name: "Documents" }).click();
	await expect(page.getByText(/No documents yet/)).toBeVisible();

	// Create a text document and edit it.
	await page.getByRole("button", { name: "New text document" }).click();
	const create = page.getByRole("dialog", { name: "New text document" });
	await create.getByRole("textbox", { name: "Name" }).fill("Notes");
	await create.getByRole("button", { name: "Create" }).click();
	await expect(page).toHaveURL(/\/documents\/[^/]+$/);
	const documentId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
	const save = page.getByRole("button", { name: "Save" });
	await expect(save).toBeDisabled();
	await page
		.getByRole("textbox", { name: "Text" })
		.fill("# Roses\n\nThe secret word is marigold.");
	await save.click();
	await expect(save).toBeDisabled();
	await expect(page.getByText("37 chars", { exact: true })).toBeVisible();
	await expect(page.getByRole("combobox", { name: "Type" })).toHaveText("Text");
	const saved = await parseResponse(
		api.api.projects[":id"].documents[":documentId"].$get({
			param: { id: project.id, documentId },
		}),
	);
	expect(saved.text).toBe("# Roses\n\nThe secret word is marigold.");

	// Upload a file from the documents tab.
	await page.getByRole("link", { name: "Back to Garden" }).click();
	await expect(page).toHaveURL(/\?tab=documents$/);
	await page.getByLabel("Files to upload").setInputFiles({
		name: "plan.md",
		mimeType: "text/markdown",
		buffer: Buffer.from("Plant tulips in autumn."),
	});
	const documents = page.getByRole("table", { name: "Documents" });
	await expect(documents.getByRole("link", { name: "plan.md" })).toBeVisible();
	await expect(documents.getByRole("link", { name: "Notes" })).toBeVisible();

	// A chat in the project gets the document tools and reads a document.
	llm.replyToolCalls([
		{ name: "read_project_document", arguments: { documentId } },
	]);
	llm.reply("The secret word is marigold.");
	await send(page, "What is the secret word?");
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText("The secret word is marigold.")).toBeVisible();
	const [first, second] = llm.requestsOf("reply");
	const tools = JSON.stringify(first?.body.tools);
	expect(tools).toContain("search_project_documents");
	expect(tools).toContain("read_project_document");
	expect(systemPrompt(first)).toContain(documentId);
	expect(JSON.stringify(second?.body.messages)).toContain(
		"The secret word is marigold.",
	);
	await reply
		.getByRole("button", { name: /^read_project_document( · |$)/ })
		.click();
	await expect(
		reply.getByRole("button", { name: /^read_project_document Notes/ }),
	).toBeVisible();

	// The generation details tell what the reply was given of the project.
	const details = await openGenerationDetails(page, reply);
	const context = details.getByRole("region", { name: "Project" });
	await expect(context.getByRole("link", { name: "Garden" })).toHaveAttribute(
		"href",
		`/p/${project.id}`,
	);
	const listed = context.getByRole("list", { name: "Project documents" });
	await expect(listed).toContainText("Notes");
	await expect(listed).toContainText("plan.md");
	await expect(
		context.getByRole("list", { name: "Document tools" }),
	).toContainText("read_project_document");
});

test("tells a new document's type by its name and changes it on its page", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Garden");
	const documents = page.getByRole("table", { name: "Documents" });
	const typeOf = (name: string) =>
		documents
			.getByRole("row")
			.filter({ hasText: name })
			.getByRole("cell")
			.nth(1);
	const type = page.getByRole("combobox", { name: "Type" });
	const back = page.getByRole("link", { name: "Back to Garden" });
	await page.goto(`/p/${id}?tab=documents`);
	for (const [name, label] of [
		["roses.md", "Markdown"],
		["tulips.txt", "Text"],
	] as const) {
		await page.getByRole("button", { name: "New text document" }).click();
		const create = page.getByRole("dialog", { name: "New text document" });
		await create.getByRole("textbox", { name: "Name" }).fill(name);
		await create.getByRole("button", { name: "Create" }).click();
		await expect(page.getByRole("heading", { name })).toBeVisible();
		await expect(type).toHaveText(label);
		await back.click();
		await expect(typeOf(name)).toHaveText(label);
	}

	await documents.getByRole("link", { name: "tulips.txt" }).click();
	const save = page.getByRole("button", { name: "Save", exact: true });
	await expect(save).toBeDisabled();
	await type.focus();
	await page.keyboard.press("Enter");
	await expect(page.getByRole("option", { name: "Text" })).toBeFocused();
	await page.keyboard.press("ArrowUp");
	// The list moves the focus only after a timeout.
	await expect(page.getByRole("option", { name: "Markdown" })).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(type).toHaveText("Markdown");
	await expect(type).toBeFocused();
	await save.click();
	await expect(save).toBeDisabled();
	await back.click();
	await expect(typeOf("tulips.txt")).toHaveText("Markdown");
	await expect(typeOf("roses.md")).toHaveText("Markdown");
});

// The server runs in a child process to see all it prints.
restartTest(
	"names a file that is too large to upload, without the server logging anything",
	async ({ page, api, childServer }) => {
		const project = await parseResponse(
			api.api.projects.$post({ json: { name: "Garden" } }),
		);
		await page.goto(`/p/${project.id}?tab=documents`);
		const response = page.waitForResponse(/\/documents\/upload$/);
		await page.getByLabel("Files to upload").setInputFiles([
			{
				name: "huge.pdf",
				mimeType: "application/pdf",
				buffer: Buffer.alloc(21 * 1024 * 1024 + 1, "a"),
			},
			{
				name: "plan.md",
				mimeType: "text/markdown",
				buffer: Buffer.from("Plant tulips in autumn."),
			},
		]);
		expect((await response).status()).toBe(413);
		const toast = page
			.getByRole("listitem")
			.filter({ hasText: 'Could not upload "huge.pdf"' });
		await expect(toast).toContainText("The request exceeds");
		// The other file is taken, and the page can upload again.
		const documents = page.getByRole("table", { name: "Documents" });
		await expect(documents.getByRole("link")).toHaveText(["plan.md"]);
		await expect(
			page.getByRole("button", { name: "Upload", exact: true }),
		).toBeEnabled();
		await childServer.stop("SIGTERM");
		expect(childServer.output.trim()).toBe(
			`Server listening on ${childServer.url}`,
		);
	},
);

test("moves a conversation to a project with the keyboard", async ({
	page,
	api,
}) => {
	const projects: Record<string, string> = {};
	for (const name of ["Garden", "Kitchen", "Garage"]) {
		const project = await parseResponse(
			api.api.projects.$post({ json: { name } }),
		);
		projects[name] = project.id;
	}
	const chat = await createConversation(api, { title: "Loose chat" });
	await page.goto("/");
	const actions = sidebar(page).getByRole("button", {
		name: "Actions for Loose chat",
	});
	const dialog = page.getByRole("dialog", { name: "Move to project" });
	const search = dialog.getByRole("combobox", { name: "Search projects" });
	const options = dialog.getByRole("option");
	const selected = dialog.locator("[role=option][aria-selected=true]");
	const openWithKeyboard = async () => {
		await actions.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("menu")).toBeVisible();
		await page.keyboard.press("m");
		await expect(
			page.getByRole("menuitem", { name: "Move to project…" }),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(search).toBeFocused();
	};
	const projectOf = async () => (await getConversation(api, chat.id)).projectId;

	// Escape closes it without moving the conversation.
	await openWithKeyboard();
	await expect(options).toHaveText(["Garage", "Kitchen", "Garden"]);
	await expect(selected).toHaveText("Garage");
	await page.keyboard.press("ArrowDown");
	await expect(selected).toHaveText("Kitchen");
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	expect(await projectOf()).toBeNull();

	// The arrow keys choose, also among the projects found by typing.
	await openWithKeyboard();
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await expect(selected).toHaveText("Garden");
	await page.keyboard.press("ArrowUp");
	await expect(selected).toHaveText("Kitchen");
	await page.keyboard.type("gar");
	await expect(options).toHaveText(["Garage", "Garden"]);
	await expect(selected).toHaveText("Garage");
	await page.keyboard.press("ArrowDown");
	await expect(selected).toHaveText("Garden");
	await page.keyboard.press("Enter");
	await expect(dialog).toHaveCount(0);
	await expect(
		sidebar(page).getByRole("link", { name: "Loose chat in project Garden" }),
	).toBeVisible();
	await expect.poll(projectOf).toBe(projects.Garden);
});

test("keeps the project search typed while the menu that opened it is closing", async ({
	page,
	api,
}) => {
	for (const name of ["Garden", "Garage"]) {
		await api.api.projects.$post({ json: { name } });
	}
	await createConversation(api, { title: "Loose chat" });
	await page.goto("/");
	await expect(
		sidebar(page).getByRole("link", { name: "Loose chat" }),
	).toBeVisible();
	await closeMenusSlowly(page);
	const menu = page.locator("[data-slot=dropdown-menu-content]");
	await chooseConversationAction(page, "Loose chat", "Move to project…");
	const search = page.getByRole("combobox", { name: "Search projects" });
	await expect(search).toBeFocused();
	await page.keyboard.type("gar");
	await expect(menu).toHaveCount(1);
	await expect(menu).toHaveCount(0);
	await nextFrames(page);
	await expect(search).toBeFocused();
	await page.keyboard.type("d");
	await expect(search).toHaveValue("gard");
	await expect(page.getByRole("option")).toHaveText(["Garden"]);
});

test("asks before a reload or closing the tab with unsaved changes to a document", async ({
	page,
	api,
}) => {
	const project = await parseResponse(
		api.api.projects.$post({ json: { name: "Garden" } }),
	);
	const document = await parseResponse(
		api.api.projects[":id"].documents.$post({
			param: { id: project.id },
			json: { name: "Notes", text: "Water in the morning." },
		}),
	);
	const dialogs: string[] = [];
	let answer: "accept" | "dismiss" = "dismiss";
	page.on("dialog", async (dialog) => {
		dialogs.push(dialog.type());
		await dialog[answer]();
	});
	const reload = () => page.evaluate(() => location.reload());
	const text = page.getByRole("textbox", { name: "Text" });
	await page.goto(`/p/${project.id}/documents/${document.id}`);
	await expect(text).toHaveValue("Water in the morning.");

	// Nothing to lose: it reloads at once.
	await text.click();
	await page.reload();
	await expect(text).toHaveValue("Water in the morning.");
	expect(dialogs).toEqual([]);

	await text.click();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Water at night.");
	await expect(page.getByText(/Unsaved changes/)).toBeVisible();
	await reload();
	await expect.poll(() => dialogs).toEqual(["beforeunload"]);
	await expect(text).toHaveValue("Water at night.");

	await page.close({ runBeforeUnload: true });
	await expect.poll(() => dialogs).toEqual(["beforeunload", "beforeunload"]);
	expect(page.isClosed()).toBe(false);
	await expect(text).toHaveValue("Water at night.");

	// Leaving anyway drops the changes.
	answer = "accept";
	await page.reload();
	await expect(text).toHaveValue("Water in the morning.");
	expect(dialogs).toHaveLength(3);

	// Saved changes need no question.
	await text.click();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Water at noon.");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText(/Unsaved changes/)).toHaveCount(0);
	await page.reload();
	await expect(text).toHaveValue("Water at noon.");
	expect(dialogs).toHaveLength(3);
});

test("asks before a project's unsaved instructions are lost", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await parseResponse(
		api.api.projects.$post({
			json: { name: "Garden", instructions: "Be brief." },
		}),
	);
	const dialogs: string[] = [];
	page.on("dialog", async (dialog) => {
		dialogs.push(dialog.type());
		await dialog.dismiss();
	});
	await page.goto(`/p/${id}?tab=system-prompt`);
	const text = page.getByRole("textbox", { name: "Instructions" });
	const tab = (name: string) => page.getByRole("tab", { name });
	const question = page.getByRole("dialog", {
		name: "Discard unsaved changes?",
	});
	const answer = async (name: string) => {
		await question.getByRole("button", { name }).click();
		await expect(question).toHaveCount(0);
	};
	await text.fill("Be brief. Name the plants.");
	await expect(page.getByText("Unsaved changes")).toBeVisible();

	await test.step("reloading", async () => {
		await page.evaluate(() => location.reload());
		await expect.poll(() => dialogs).toEqual(["beforeunload"]);
		await expect(text).toHaveValue("Be brief. Name the plants.");
	});

	await test.step("clicking another tab, once per click", async () => {
		await tab("Chats").click();
		await answer("Keep editing");
		await expect(tab("Chats")).toBeFocused();
		await nextFrames(page);
		await expect(question).toHaveCount(0);
		await expect(tab("System Prompt")).toHaveAttribute("aria-selected", "true");
		await expect(text).toHaveValue("Be brief. Name the plants.");
	});

	await test.step("choosing another tab with the keyboard", async () => {
		await tab("System Prompt").focus();
		await page.keyboard.press("ArrowLeft");
		await expect(tab("Documents")).toBeFocused();
		await expect(question).toHaveCount(0);
		for (const key of ["Enter", "Space"]) {
			await page.keyboard.press(key);
			await expect(question).toBeVisible();
			await nextFrames(page);
			await expect(question).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(question).toHaveCount(0);
			await expect(tab("Documents")).toBeFocused();
		}
		await expect(text).toHaveValue("Be brief. Name the plants.");
	});

	await test.step("starting a chat, which is kept", async () => {
		llm.reply("Just above a bud.");
		await send(page, "Where do I cut?");
		await answer("Keep editing");
		await expect(page).toHaveURL(`/p/${id}?tab=system-prompt`);
		await expect(text).toHaveValue("Be brief. Name the plants.");
		await expect(messageBox(page)).toHaveValue("");
		await expect(
			sidebar(page).getByRole("link", { name: /in project Garden$/ }),
		).toHaveCount(1);
		// It got the instructions saved.
		await expect.poll(() => llm.requestsOf("reply").length).toBe(1);
		const system = systemPrompt(llm.requestsOf("reply")[0]);
		expect(system).toContain("Be brief.");
		expect(system).not.toContain("Name the plants.");
	});

	await test.step("discarding", async () => {
		await tab("Chats").click();
		await answer("Discard changes");
		await expect(page).toHaveURL(`/p/${id}`);
		await expect(
			page.getByRole("list", { name: "Project conversations" }),
		).toBeVisible();
		await nextFrames(page);
		await expect(question).toHaveCount(0);
		await tab("System Prompt").click();
		await expect(text).toHaveValue("Be brief.");
	});
	expect(dialogs).toEqual(["beforeunload"]);
});

test("goes on with a navigation once the changes being saved are saved", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Garden");
	const document = await parseResponse(
		api.api.projects[":id"].documents.$post({
			param: { id },
			json: { name: "Notes", text: "Water in the morning." },
		}),
	);
	let release = () => {};
	await page.route(/\/api\/projects\//, async (route) => {
		if (route.request().method() === "PATCH") {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		}
		await route.continue();
	});
	const question = page.getByRole("dialog", {
		name: "Discard unsaved changes?",
	});
	const save = async () => {
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
	};
	const finishSaving = async () => {
		await expect(question).toContainText("are still being saved");
		await expect(
			question.getByRole("button", { name: "Keep editing" }),
		).toBeFocused();
		await expect(
			question.getByRole("button", { name: "Discard changes" }),
		).toBeDisabled();
		release();
		await expect(question).toHaveCount(0);
	};

	await test.step("to another tab, which has the focus", async () => {
		await page.goto(`/p/${id}?tab=system-prompt`);
		await page.getByRole("textbox", { name: "Instructions" }).fill("Be brief.");
		await save();
		const documents = page.getByRole("tab", { name: "Documents" });
		await documents.click();
		await finishSaving();
		await expect(page).toHaveURL(`/p/${id}?tab=documents`);
		await expect(documents).toBeFocused();
		await nextFrames(page);
		await expect(question).toHaveCount(0);
	});

	await test.step("back in the history", async () => {
		await page.getByRole("link", { name: "Notes" }).click();
		await expect(page).toHaveURL(`/p/${id}/documents/${document.id}`);
		await page.getByRole("textbox", { name: "Text" }).fill("Water at night.");
		await save();
		await page.evaluate(() => history.back());
		await finishSaving();
		await expect(page).toHaveURL(`/p/${id}?tab=documents`);
	});
});

for (const place of ["page", "sidebar"] as const) {
	test(`deletes a project with unsaved instructions from its ${place}`, async ({
		page,
		api,
	}) => {
		const { id } = await createProject(api, "Garden");
		await page.goto(`/p/${id}?tab=system-prompt`);
		await page.getByRole("textbox", { name: "Instructions" }).fill("Draft");
		await expect(page.getByText("Unsaved changes")).toBeVisible();
		if (place === "page") {
			await deleteOpenProject(page);
		} else {
			await chooseProjectAction(page, "Garden", "Delete…");
			await page
				.getByRole("dialog", { name: 'Delete "Garden"?' })
				.getByRole("button", { name: "Delete project" })
				.click();
		}
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(
			page.getByText('Project "Garden" moved to the trash'),
		).toBeVisible();
		await expect(
			projectsSection(page).getByText("No projects yet"),
		).toBeVisible();
	});
}

test("restores a project on its page, with its document and the unsent message", async ({
	page,
	api,
}) => {
	const project = await parseResponse(
		api.api.projects.$post({ json: { name: "Garden" } }),
	);
	const document = await parseResponse(
		api.api.projects[":id"].documents.$post({
			param: { id: project.id },
			json: { name: "Notes", text: "Water in the morning." },
		}),
	);
	await createConversation(api, { title: "Rose chat", projectId: project.id });
	await page.goto(`/p/${project.id}`);
	await messageBox(page).fill("How do I prune roses?");
	await deleteOpenProject(page);
	await expect(page).toHaveURL(/\/$/);

	// The URL of its document only leads to the project.
	await page.goto(`/p/${project.id}/documents/${document.id}`);
	await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
	await expect(
		page.getByText("This document's project is in the trash"),
	).toBeVisible();
	await expect(page.getByRole("textbox", { name: "Text" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
	await page.getByRole("link", { name: "Open Garden" }).click();

	await expect(page).toHaveURL(`/p/${project.id}`);
	await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
	await expect(
		page.getByText(/This project is in the trash with its documents and 1/),
	).toBeVisible();
	await expect(messageBox(page)).toHaveCount(0);
	await expect(page.getByRole("tab")).toHaveCount(0);

	// From one page to the other at once, without waiting for the project to be
	// fetched again or showing the loading page between.
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(
		new RegExp(`/api/projects/${project.id}$`),
		async (route) => {
			await released;
			await route.continue();
		},
	);
	const stopRecording = await recordFrames(page, "main", {
		count: "form textarea",
	});
	await page.getByRole("button", { name: "Restore" }).click();
	await expect(messageBox(page)).toHaveValue("How do I prune roses?");
	const refetched = page.waitForResponse(
		(response) =>
			response.request().method() === "GET" &&
			response.url().endsWith(`/api/projects/${project.id}`),
	);
	release();
	await refetched;
	await expect(
		page
			.getByRole("list", { name: "Project conversations" })
			.getByRole("link", { name: /Rose chat/ }),
	).toBeVisible();
	await nextFrames(page);
	const frames = await stopRecording();
	const restoredAt = frames.findIndex((frame) => frame.count > 0);
	expect(restoredAt).toBeGreaterThan(0);
	for (const [index, { text, count }] of frames.entries()) {
		expect(text).toContain("Garden");
		expect(text).not.toContain("Loading the project…");
		expect(text.includes("This project is in the trash")).toBe(
			index < restoredAt,
		);
		expect(count).toBe(index < restoredAt ? 0 : 1);
	}

	await page.getByRole("tab", { name: "Documents" }).click();
	await page.getByRole("link", { name: "Notes" }).click();
	await expect(page.getByRole("textbox", { name: "Text" })).toHaveValue(
		"Water in the morning.",
	);
	await expect(page.getByRole("textbox", { name: "Text" })).toBeEditable();
});

for (const { screen, width } of [
	{ screen: "wide", width: 1280 },
	{ screen: "narrow", width: 390 },
]) {
	test(`cuts long names off within the dialog moving a conversation on a ${screen} screen`, async ({
		page,
		api,
	}) => {
		const title = "A conversation about the roses in the garden ".repeat(3);
		const name = "Notes on the ferries of the East African coast ".repeat(3);
		await api.api.projects.$post({ json: { name } });
		await createConversation(api, { title: title.trim() });
		await page.setViewportSize({ width, height: 800 });
		await page.goto("/");
		if (screen === "narrow") {
			await page.getByRole("button", { name: "Open sidebar" }).click();
		}
		await chooseConversationAction(page, title.trim(), "Move to project…");
		const dialog = page.getByRole("dialog", { name: "Move to project" });
		await expect(dialog.getByRole("option")).toHaveCount(1);
		await animationsFinished(dialog);

		const parts = [
			dialog.getByText(title.trim()),
			dialog.getByRole("combobox", { name: "Search projects" }),
			dialog.getByRole("option"),
			dialog.getByText(name.trim()),
		];
		const box = await boxOf(dialog);
		for (const part of parts) {
			const inner = await boxOf(part);
			expect(inner.x).toBeGreaterThanOrEqual(box.x);
			expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width);
		}
		for (const text of [title, name]) {
			const element = dialog.getByText(text.trim());
			await expect(element).toHaveCSS("text-overflow", "ellipsis");
			expect(await element.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
				true,
			);
		}
	});
}

test("wraps a project's long unspaced name within the dialog deleting it", async ({
	page,
	api,
}) => {
	const project = await parseResponse(
		api.api.projects.$post({ json: { name: "Ferries".repeat(20) } }),
	);
	await page.goto(`/p/${project.id}`);
	await page.getByRole("button", { name: "Project actions" }).click();
	await page.getByRole("menuitem", { name: "Delete…" }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("moved to the trash");
	expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
});

test("keeps the back link's arrow and tells a PDF's text from the name field on a narrow dark screen", async ({
	page,
	api,
}) => {
	const name = "Notes on the ferries of the East African coast "
		.repeat(3)
		.trim();
	const { id } = await createProject(api, name);
	const document = await parseResponse(
		api.api.projects[":id"].documents.upload.$post({
			param: { id },
			form: {
				file: new File([pdfBytes({ pages: [["Ferries"]] })], "ferries.pdf", {
					type: "application/pdf",
				}),
			},
		}),
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto(`/p/${id}/documents/${document.id}`);
	const text = page.getByRole("textbox", { name: "Extracted text" });
	await expect(text).toHaveValue(/Ferries/);
	await expect(
		page.getByRole("link", { name: `Back to ${name}` }).locator("svg"),
	).toHaveCSS("width", "16px");
	const nameBackground = await page
		.getByRole("textbox", { name: "Name" })
		.evaluate((e) => getComputedStyle(e).backgroundColor);
	await expect(text).not.toHaveCSS("background-color", nameBackground);
});

test("gives a document's name and the link back the width of a narrow screen", async ({
	page,
	api,
}) => {
	const project = "Notes on the ferries of the East African coast in the rains";
	const { id } = await createProject(api, project);
	const documents = api.api.projects[":id"].documents;
	const name = "Interviews with the harbour master about the ferries, final";
	const pdf = await parseResponse(
		documents.upload.$post({
			param: { id },
			form: {
				file: new File([pdfBytes({ pages: [["Ferries"]] })], `${name}.pdf`, {
					type: "application/pdf",
				}),
			},
		}),
	);
	const text = await parseResponse(
		documents.$post({ param: { id }, json: { name, text: "Ferries" } }),
	);
	await page.setViewportSize({ width: 390, height: 844 });
	const heading = page.getByRole("main").getByRole("heading", { level: 1 });
	const back = page.getByRole("link", { name: `Back to ${project}` });
	const save = page.getByRole("button", { name: "Save" });

	await page.goto(`/p/${id}/documents/${pdf.id}`);
	await expect(heading).toHaveText(`${name}.pdf`);
	await expect(back).toBeVisible();
	const open = page.getByRole("link", { name: "Open original file" });
	for (const screen of [390, 430, 440, 460, 480]) {
		await page.setViewportSize({ width: screen, height: 844 });
		const { width } = await boxOf(page.getByRole("textbox", { name: "Name" }));
		expect((await boxOf(heading)).width).toBeCloseTo(width, 0);
		// Shrunk to its text where that fits on one line.
		const backBox = await boxOf(back);
		if (backBox.height > 25) expect(backBox.width).toBeCloseTo(width, 0);
		for (const action of [open, save]) {
			expect((await boxOf(action)).y).toBeGreaterThanOrEqual(
				backBox.y + backBox.height,
			);
		}
	}

	// Save alone leaves the name enough room beside it.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/p/${id}/documents/${text.id}`);
	await expect(heading).toHaveText(name);
	const headingBox = await boxOf(heading);
	const saveBox = await boxOf(save);
	expect(saveBox.x).toBeGreaterThanOrEqual(headingBox.x + headingBox.width);
	expect(saveBox.y).toBeLessThan(headingBox.y + headingBox.height);
});

test("keeps a PDF's page in place while its name is being saved", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Garden");
	const document = await parseResponse(
		api.api.projects[":id"].documents.upload.$post({
			param: { id },
			form: {
				file: new File([pdfBytes({ pages: [["Ferries"]] })], "a.pdf", {
					type: "application/pdf",
				}),
			},
		}),
	);
	const release = await holdDocumentSaves(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/p/${id}/documents/${document.id}`);
	const name = page.getByRole("textbox", { name: "Name" });
	await expect(name).toHaveValue("a.pdf");
	await expect(
		page.getByRole("link", { name: "Back to Garden" }),
	).toBeVisible();
	for (const width of [390, 420, 430, 440, 480, 560, 570]) {
		await test.step(`${width}px wide`, async () => {
			await page.setViewportSize({ width, height: 844 });
			await name.fill(`${width}.pdf`);
			await nextFrames(page);
			const stop = await recordFrames(page, "main form");
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
			await nextFrames(page);
			release();
			await expect(
				page.getByRole("heading", { name: `${width}.pdf` }),
			).toBeVisible();
			await expect(
				page.getByRole("button", { name: "Save", exact: true }),
			).toBeVisible();
			const frames = await stop();
			expect(new Set(frames.map((frame) => frame.top)).size).toBe(1);
		});
	}
});

// The widths are those where the heading or the link back is about to wrap.
for (const { kind, field, widths } of [
	{ kind: "text", field: "Text", widths: [440, 450, 710, 720, 960, 970, 980] },
	{ kind: "PDF", field: "Name", widths: [580, 600, 840, 1020, 1280] },
]) {
	test(`keeps the lines above a ${kind} document's form while it is being saved`, async ({
		page,
		api,
	}) => {
		const project =
			"Field notes and source documents of the East African coast survey";
		const name =
			"Interviews with the harbour master about the ferries of the coast";
		const { id } = await createProject(api, project);
		const documents = api.api.projects[":id"].documents;
		const document = await parseResponse(
			kind === "text"
				? documents.$post({ param: { id }, json: { name, text: "Ferries" } })
				: documents.upload.$post({
						param: { id },
						form: {
							file: new File([pdfBytes({ pages: [["Ferries"]] })], name, {
								type: "application/pdf",
							}),
						},
					}),
		);
		const release = await holdDocumentSaves(page);
		await page.goto(`/p/${id}/documents/${document.id}`);
		const input = page.getByRole("textbox", { name: field, exact: true });
		await expect(
			page.getByRole("link", { name: `Back to ${project}` }),
		).toBeVisible();
		const save = page.getByRole("button", { name: "Save", exact: true });
		for (const [index, width] of widths.entries()) {
			await test.step(`${width}px wide`, async () => {
				await page.setViewportSize({ width, height: 844 });
				// Names of the same length, so that they wrap alike.
				await input.fill(`${name.slice(0, -1)}${index % 2 === 0 ? "s" : "t"}`);
				await nextFrames(page);
				const stop = await recordFrames(page, "main form");
				await save.click();
				await expect(
					page.getByRole("button", { name: "Saving…", exact: true }),
				).toBeVisible();
				await nextFrames(page);
				const frames = await stop();
				expect
					.soft(new Set(frames.map((frame) => frame.top)).size, `${width}px`)
					.toBe(1);
				release();
				await expect(page.getByText("Unsaved changes")).toBeHidden();
				await expect(save).toBeVisible();
			});
		}
	});
}

for (const [screen, width] of [
	["wide", 1280],
	["narrow", 390],
] as const) {
	test(`puts the folder and the buttons on the first line of a project's name on a ${screen} screen`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize({ width, height: 844 });
		const main = page.getByRole("main");
		const heading = main.getByRole("heading", { level: 1 });
		const folder = main.locator("svg").first();
		const settings = main.getByRole("button", {
			name: "Settings",
			exact: true,
		});
		const actions = main.getByRole("button", { name: "Project actions" });
		for (const name of ["Garden", "Ferries of the coast ".repeat(6).trim()]) {
			const { id } = await createProject(api, name);
			await page.goto(`/p/${id}`);
			await expect(heading).toHaveText(name);
			await expect(page).toHaveTitle(`${name} - Chat AI Workbench`);
			const box = await boxOf(heading);
			if (name === "Garden") expect(box.height).toBe(28);
			else expect(box.height).toBeGreaterThan(28);
			const folderBox = await boxOf(folder);
			expect([folderBox.width, folderBox.height]).toEqual([16, 16]);
			expect(folderBox.x + folderBox.width).toBeLessThan(box.x);
			const settingsBox = await boxOf(settings);
			const actionsBox = await boxOf(actions);
			expect(box.x + box.width).toBeLessThan(settingsBox.x);
			expect(actionsBox.x - (settingsBox.x + settingsBox.width)).toBeCloseTo(
				4,
				1,
			);
			for (const { y, height } of [folderBox, settingsBox, actionsBox]) {
				expect(y + height / 2).toBeCloseTo(box.y + 14, 0);
			}
		}

		const tooltip = page.getByRole("tooltip");
		for (const [button, label] of [
			[settings, "Settings"],
			[actions, "Project actions"],
		] as const) {
			await button.hover();
			await expect(tooltip).toHaveText(label);
			await heading.hover();
			await expect(tooltip).toHaveCount(0);
		}
		await actions.click();
		await expect(page.getByRole("menuitem", { name: "Delete…" })).toBeVisible();
	});
}

for (const [screen, width] of [
	["wide", 1280],
	["narrow", 390],
] as const) {
	test(`wraps long unspaced names in the headings of a project and its document on a ${screen} screen`, async ({
		page,
		api,
	}) => {
		const project = "Ferries".repeat(20);
		const name = "Harbour".repeat(20);
		const { id } = await parseResponse(
			api.api.projects.$post({ json: { name: project } }),
		);
		const document = await parseResponse(
			api.api.projects[":id"].documents.$post({
				param: { id },
				json: { name, text: "Ferries" },
			}),
		);
		await page.setViewportSize({ width, height: 844 });
		const main = page.getByRole("main");
		const overflow = () => main.evaluate((e) => e.scrollWidth - e.clientWidth);

		await page.goto(`/p/${id}`);
		await expect(main.getByRole("heading", { name: project })).toBeVisible();
		expect(await overflow()).toBe(0);
		await expect(
			page.getByRole("button", { name: "Project actions" }),
		).toBeInViewport({ ratio: 1 });

		await page.goto(`/p/${id}/documents/${document.id}`);
		await expect(main.getByRole("heading", { name })).toBeVisible();
		await expect(
			page.getByRole("link", { name: `Back to ${project}` }),
		).toBeVisible();
		expect(await overflow()).toBe(0);
		await expect(page.getByRole("button", { name: "Save" })).toBeInViewport({
			ratio: 1,
		});
	});
}

for (const [screen, width] of [
	["wide", 1280],
	["narrow", 390],
] as const) {
	test(`tells of a rename that failed after its dialog was closed within a toast on a ${screen} screen`, async ({
		page,
		api,
	}) => {
		const name = "Ferries".repeat(20);
		const { id } = await createProject(api, name);
		await createProject(api, "Garden");
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route(`**/api/projects/${id}`, async (route) => {
			if (route.request().method() === "PATCH") await held;
			await route.continue();
		});
		await page.setViewportSize({ width, height: 844 });
		await page.goto("/");
		if (screen === "narrow") {
			await page.getByRole("button", { name: "Open sidebar" }).click();
		}
		await chooseProjectAction(page, name, "Rename…");
		const dialog = page.getByRole("dialog", { name: "Rename project" });
		await dialog.getByRole("textbox", { name: "Name" }).fill("Harbour");
		await dialog.getByRole("button", { name: "Save" }).click();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);

		// The server refuses to rename it then.
		await api.api.projects[":id"].$delete({ param: { id } });
		await chooseProjectAction(page, "Garden", "Rename…");
		const input = dialog.getByRole("textbox", { name: "Name" });
		await input.fill("Kitchen");
		release();
		const toast = page.locator("[data-sonner-toast]");
		await expect(toast).toHaveCount(1);
		await expect(toast.locator("[data-title]")).toHaveText(
			`Could not rename the project "${name}"`,
		);
		await expect(toast.locator("[data-description]")).toHaveText(/trash/);
		await expect(toast).toBeInViewport({ ratio: 1 });
		for (const part of [
			toast,
			toast.locator("[data-title]"),
			toast.locator("[data-description]"),
		]) {
			expect(await part.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
		}
		await expect(input).toHaveValue("Kitchen");
		await expect(input).toBeFocused();
	});
}

// Holds the saves of documents; the function returned lets the held one go on.
async function holdDocumentSaves(page: Page): Promise<() => void> {
	let release = () => {};
	await page.route(/\/documents\/[^/]+$/, async (route) => {
		if (route.request().method() === "PATCH") {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		}
		await route.continue();
	});
	return () => release();
}

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("not shown");
	return box;
}
