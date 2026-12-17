import { createConversation, getConversation } from "../src/api.ts";
import type { LlmRequest } from "../src/fake-llm.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig, PROVIDER } from "../src/server.ts";
import {
	assistantMessages,
	chooseConversationAction,
	composer,
	mainThread,
	projectsSection,
	send,
	sidebar,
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

	// Deleting the project moves its conversation to the trash.
	await page.getByRole("button", { name: "Project actions" }).click();
	await page.getByRole("menuitem", { name: "Delete project" }).click();
	const confirm = page.getByRole("dialog", { name: 'Delete "Garden"?' });
	await expect(confirm).toContainText("deleted for good");
	await expect(confirm).toContainText("moved to the trash");
	await confirm.getByRole("button", { name: "Delete project" }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(projectLink).toHaveCount(0);
	await expect(
		sidebar(page).getByRole("link", { name: "Loose chat", exact: true }),
	).toBeVisible();
	await expect(sidebar(page).getByRole("link")).toHaveCount(1);
	const deleted = await getConversation(api, conversationId);
	expect(deleted.deletedAt).not.toBeNull();
	expect(deleted.projectId).toBeNull();

	await page.goto("/settings/trash");
	await expect(
		page
			.getByRole("list", { name: "Deleted conversations" })
			.getByRole("listitem"),
	).toHaveCount(1);
});
