import { parseResponse } from "hono/client";
import { createConversation, getConversation } from "../src/api.ts";
import type { LlmRequest } from "../src/fake-llm.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig, PROVIDER } from "../src/server.ts";
import {
	assistantMessages,
	chooseConversationAction,
	composer,
	deleteOpenProject,
	mainThread,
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

	// Set its instructions and preset.
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Project settings" });
	await settings
		.getByRole("textbox", { name: "Instructions" })
		.fill("Answer like a gardener.");
	await settings.getByRole("combobox", { name: "Preset" }).click();
	await page.getByRole("option", { name: "Garden preset" }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(settings).toBeHidden();
	await expect(
		composer(page).getByRole("button", { name: "Preset" }),
	).toHaveText(/Garden preset/);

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
	await page.getByRole("menuitem", { name: "Delete project" }).click();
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
	await page.goto("/settings/trash");
	await expect(
		trashProjects(page).getByRole("listitem", { name: "Garden" }),
	).toBeVisible();
	await expect(page.getByText("No deleted conversations.")).toBeVisible();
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

	await page.goto("/settings/trash");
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
	await page.goto("/settings/trash");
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
	await expect(page.getByText("Markdown · 37 chars")).toBeVisible();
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
