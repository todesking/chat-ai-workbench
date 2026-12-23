import { createConversation, createProject } from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { type SceneContext, scene } from "../src/scene.ts";
import { trashConversations, trashProjects } from "../src/ui.ts";

const LONG_TITLE =
	"How do the ferries between Dar es Salaam and Zanzibar run in the rainy season, and which of them takes cars?";
const LONG_PROJECT =
	"Field notes and source documents of the East African coast survey";

async function trashProject({ api }: SceneContext, name: string) {
	const { id } = await createProject(api, name);
	await createConversation(api, { title: "In the project", projectId: id });
	await api.api.projects[":id"].$delete({ param: { id } });
}

async function trashConversation({ api }: SceneContext, title: string) {
	const { id } = await createConversation(api, { title });
	await api.api.conversations[":id"].$delete({ param: { id } });
}

scene(
	"list",
	{
		checks: [
			"The projects and the conversations are in lists under their own headings, told apart at a glance.",
			"Each item has its name over a muted line with the time of deletion (and the counts of a project), and Restore and Delete permanently side by side at its right.",
			"Long names are cut off with an ellipsis; on the narrow screen enough of them is left to tell the items apart.",
			"Delete permanently is red and readable, Restore is not red.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		await trashProject(context, LONG_PROJECT);
		await trashProject(context, "Garden");
		await trashConversation(context, LONG_TITLE);
		await trashConversation(context, "Short title");
		await page.goto("/trash");
		await expect(trashProjects(page).getByRole("listitem")).toHaveCount(2);
		await expect(trashConversations(page).getByRole("listitem")).toHaveCount(2);
		await shot();
	},
);

scene(
	"projects-only",
	{
		checks: [
			"Under the heading Conversations a muted text tells that there are no deleted conversations.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		await trashProject(context, "Garden");
		await page.goto("/trash");
		const empty = page.getByText("No deleted conversations.");
		await expect(empty).toBeVisible();
		await shot("", { around: [trashProjects(page), empty], margin: 40 });
	},
);

scene(
	"delete-dialogs",
	{
		checks: [
			"The name of what is deleted stands out in the text and wraps within the dialog, however long it is.",
			"The text tells what else is deleted (messages and generations, or the numbers of documents and conversations) and that it cannot be undone.",
			"The button that deletes is red and readable, and told apart from Cancel.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { page, shot } = context;
		await trashProject(context, LONG_PROJECT);
		await trashConversation(context, LONG_TITLE);
		await page.goto("/trash");
		const dialog = page.getByRole("dialog", { name: "Delete permanently?" });
		await trashConversations(page)
			.getByRole("button", { name: "Delete permanently" })
			.click();
		await expect(dialog).toContainText("Zanzibar");
		await shot("conversation", { around: [dialog] });
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toBeHidden();
		await trashProjects(page)
			.getByRole("button", { name: "Delete permanently" })
			.click();
		await expect(dialog).toContainText("Field notes");
		await shot("project", { around: [dialog] });
	},
);
