import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	createProject,
	getConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asidePane,
	asideUserMessages,
	chooseConversationAction,
	chooseProjectAction,
	chooseRegenerate,
	projectsSection,
	sidebar,
} from "../src/ui.ts";

const WIDE = { width: 1280, height: 900 };
const NARROW = { width: 600, height: 900 };

function sidebarSheet(page: Page): Locator {
	return page.getByRole("dialog", { name: "Sidebar", includeHidden: true });
}

async function openSidebarSheet(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Open sidebar" }).click();
	await animationsFinished(sidebarSheet(page));
}

// Waits until the sidebar is where it belongs at the width.
async function resize(page: Page, size: typeof WIDE): Promise<void> {
	await page.setViewportSize(size);
	await expect(
		page.getByRole("button", { name: "Open sidebar", includeHidden: true }),
	).toHaveCount(size === WIDE ? 0 : 1);
}

type Case = {
	name: string;
	open: (page: Page) => Promise<void>;
	field: (dialog: Locator) => Locator;
	// The text is typed in two parts, with changes of the width between them.
	typed: [string, string];
	finish: (dialog: Locator) => Promise<void>;
	check: (page: Page, api: ApiClient, id: string) => Promise<void>;
};

const CASES: Case[] = [
	{
		name: "Rename conversation",
		open: (page) => chooseConversationAction(page, "Ferries", "Rename…"),
		field: (dialog) => dialog.getByLabel("Title"),
		typed: ["Har", "bour"],
		finish: (dialog) => dialog.getByRole("button", { name: "Save" }).click(),
		check: async (_, api, id) => {
			expect((await getConversation(api, id)).title).toBe("Harbour");
		},
	},
	{
		name: "Move to project",
		open: (page) =>
			chooseConversationAction(page, "Ferries", "Move to project…"),
		field: (dialog) =>
			dialog.getByRole("combobox", { name: "Search projects" }),
		typed: ["at", "las"],
		finish: async (dialog) => {
			await expect(dialog.getByRole("option")).toHaveCount(1);
			await dialog.getByRole("option", { name: "Atlas" }).click();
		},
		check: async (_, api, id) => {
			expect((await getConversation(api, id)).projectId).not.toBeNull();
		},
	},
	{
		name: "New project",
		open: (page) =>
			projectsSection(page)
				.getByRole("button", { name: "New project" })
				.click(),
		field: (dialog) => dialog.getByLabel("Name"),
		typed: ["Gar", "den"],
		finish: (dialog) => dialog.getByRole("button", { name: "Create" }).click(),
		check: async (page) => {
			await expect(page).toHaveURL(/\/p\/[^/]+$/);
			await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
		},
	},
	{
		name: "Rename project",
		open: (page) => chooseProjectAction(page, "Atlas", "Rename…"),
		field: (dialog) => dialog.getByLabel("Name"),
		typed: ["Gar", "den"],
		finish: (dialog) => dialog.getByRole("button", { name: "Save" }).click(),
		check: async (_, api) => {
			const projects = await parseResponse(
				api.api.projects.$get({ query: {} }),
			);
			expect(projects.items.map((project) => project.name).sort()).toEqual([
				"Coast",
				"Garden",
			]);
		},
	},
];

test.describe("a dialog of the sidebar", () => {
	for (const { name, open, field, typed, finish, check } of CASES) {
		for (const from of ["wide", "narrow"] as const) {
			test(`keeps "${name}" and its input from a ${from} screen on`, async ({
				page,
				api,
			}) => {
				const { id } = await createConversation(api, { title: "Ferries" });
				await createProject(api, "Atlas");
				await createProject(api, "Coast");
				const [first, second] =
					from === "wide" ? [WIDE, NARROW] : [NARROW, WIDE];
				await page.setViewportSize(first);
				await page.goto("/");
				if (from === "narrow") await openSidebarSheet(page);
				await open(page);
				const dialog = page.getByRole("dialog", { name });
				await animationsFinished(dialog);
				const input = field(dialog);
				await expect(input).toBeFocused();
				await page.keyboard.type(typed[0]);

				await resize(page, second);
				await expect(input).toHaveValue(typed[0]);
				await expect(input).toBeFocused();
				await page.keyboard.type(typed[1]);
				await resize(page, first);
				await expect(sidebarSheet(page)).toHaveCount(0);
				await expect(input).toHaveValue(typed.join(""));
				await expect(input).toBeFocused();

				await finish(dialog);
				await expect(page.getByRole("dialog")).toHaveCount(0);
				await check(page, api, id);
				// Nothing of the dialogs is left over the page.
				await page
					.getByRole("textbox", { name: "Message", exact: true })
					.click();
			});
		}
	}

	test("leaves the sheet it was opened from open", async ({ page, api }) => {
		await createConversation(api, { title: "Ferries" });
		await createProject(api, "Atlas");
		await page.setViewportSize(NARROW);
		await page.goto("/");
		await openSidebarSheet(page);
		const sheet = sidebarSheet(page);
		const closed = async (dialog: Locator, opener: Locator) => {
			await expect(dialog).toHaveCount(0);
			await expect(sheet).toHaveAttribute("data-state", "open");
			await expect(opener).toBeFocused();
		};
		const actions = sidebar(page).getByRole("button", {
			name: "Actions for Ferries",
		});

		await test.step("Rename conversation", async () => {
			await chooseConversationAction(page, "Ferries", "Rename…");
			const dialog = page.getByRole("dialog", { name: "Rename conversation" });
			await animationsFinished(dialog);
			await dialog.getByRole("heading").click();
			await dialog.getByLabel("Title").click();
			await page.keyboard.press("Tab");
			await expect(
				dialog.getByRole("button", { name: "Cancel" }),
			).toBeFocused();
			await expect(sheet).toHaveAttribute("data-state", "open");
			await page.keyboard.press("Enter");
			await closed(dialog, actions);
		});

		await test.step("Move to project, closed by a press outside", async () => {
			await chooseConversationAction(page, "Ferries", "Move to project…");
			const dialog = page.getByRole("dialog", { name: "Move to project" });
			await animationsFinished(dialog);
			await dialog.getByRole("combobox").click();
			await page.mouse.click(NARROW.width - 5, 5);
			await closed(dialog, actions);
		});

		await test.step("Delete a project, closed with Escape", async () => {
			await chooseProjectAction(page, "Atlas", "Delete…");
			const dialog = page.getByRole("dialog", { name: 'Delete "Atlas"?' });
			await animationsFinished(dialog);
			await page.keyboard.press("Escape");
			await closed(
				dialog,
				projectsSection(page).getByRole("button", {
					name: "Actions for Atlas",
				}),
			);
		});

		await test.step("New project", async () => {
			const button = projectsSection(page).getByRole("button", {
				name: "New project",
			});
			await button.click();
			const dialog = page.getByRole("dialog", { name: "New project" });
			await animationsFinished(dialog);
			await dialog.getByLabel("Name").click();
			await dialog.getByRole("button", { name: "Close" }).click();
			await closed(dialog, button);
		});

		// The sheet can still be closed.
		await page.keyboard.press("Escape");
		await expect(sheet).toHaveCount(0);
	});
});

test.describe("in an aside", () => {
	const TEXT = "Tell me more";

	async function openAside(page: Page, api: ApiClient, llm: FakeLlm) {
		llm.reply("The quoted part.");
		const { id } = await createConversation(api, { title: "Asides" });
		await sendMessage(api, id, null, "Question");
		const { activeLeafId } = await waitForConversation(api, id);
		if (activeLeafId === null) throw new Error("No reply");
		llm.reply("Aside answer");
		const reply = postedMessage(
			await sendAside(api, id, activeLeafId, "quoted part", TEXT),
			"assistant",
		);
		await waitForConversation(api, id);
		await page.goto(`/c/${id}?aside=${reply.id}`);
		await expect(asideAssistantMessages(page)).toHaveAttribute(
			"aria-busy",
			"false",
		);
		await animationsFinished(asidePane(page));
	}

	const beside = (page: Page) =>
		page.getByRole("complementary", { name: "Aside", includeHidden: true });
	const sheet = (page: Page) =>
		page.getByRole("dialog", {
			name: "Aside",
			exact: true,
			includeHidden: true,
		});

	function notes(name: string) {
		return { name, mimeType: "text/plain", buffer: Buffer.from("My notes") };
	}

	test("keeps the text and files of a message being edited", async ({
		page,
		api,
		llm,
	}) => {
		await page.setViewportSize(WIDE);
		await openAside(page, api, llm);
		const message = asideUserMessages(page);
		await message.getByRole("button", { name: "Edit" }).click();
		const editor = message.getByRole("textbox", { name: "Edit message" });
		const files = message.getByRole("list", { name: "Attachments to send" });
		await editor.fill("Tell me");
		await message.getByLabel("Files to attach").setInputFiles(notes("a.txt"));
		await expect(files).toContainText("a.txt");

		await page.setViewportSize(NARROW);
		await expect(sheet(page)).toBeVisible();
		await animationsFinished(sheet(page));
		await expect(editor).toHaveValue("Tell me");
		await expect(files).toContainText("a.txt");
		await editor.fill("Tell me less");

		await page.setViewportSize(WIDE);
		await expect(beside(page)).toBeVisible();
		await expect(editor).toHaveValue("Tell me less");
		await expect(files).toContainText("a.txt");

		llm.reply("Shorter answer");
		await message.getByRole("button", { name: "Send" }).click();
		await expect(asideAssistantMessages(page)).toContainText("Shorter answer");
		await expect(editor).toHaveCount(0);
		await expect(message).toContainText("Tell me less");
		await expect(message).toContainText("a.txt");
	});

	test("attaches a file to the edited message that was still being uploaded", async ({
		page,
		api,
		llm,
	}) => {
		await page.setViewportSize(WIDE);
		await openAside(page, api, llm);
		const release = Promise.withResolvers<void>();
		await page.route("**/api/blobs", async (route) => {
			await release.promise;
			await route.continue();
		});
		const message = asideUserMessages(page);
		await message.getByRole("button", { name: "Edit" }).click();
		await message.getByLabel("Files to attach").setInputFiles(notes("a.txt"));
		const uploading = message.getByLabel("Uploading");
		const send = message.getByRole("button", { name: "Send" });
		await expect(uploading).toBeVisible();

		await page.setViewportSize(NARROW);
		await expect(sheet(page)).toBeVisible();
		await expect(uploading).toBeVisible();
		await expect(send).toBeDisabled();
		release.resolve();
		await expect(uploading).toHaveCount(0);
		await expect(send).toBeEnabled();
		await expect(
			message.getByRole("list", { name: "Attachments to send" }),
		).toContainText("a.txt");
	});

	const DIALOGS = [
		{
			name: "Regenerate with changes",
			open: (page: Page) =>
				chooseRegenerate(
					page,
					asideAssistantMessages(page),
					"Regenerate with changes…",
				),
			finish: async (_: Page, dialog: Locator, llm: FakeLlm) => {
				llm.reply("Another answer");
				await dialog.getByRole("button", { name: "Regenerate" }).click();
				await expect(dialog).toHaveCount(0);
			},
		},
		{
			name: "Generation settings",
			open: (page: Page) =>
				asidePane(page)
					.getByRole("button", { name: "Generation settings" })
					.click(),
			finish: async (page: Page, dialog: Locator, llm: FakeLlm) => {
				await dialog.getByRole("button", { name: "Apply" }).click();
				await expect(dialog).toHaveCount(0);
				await asidePane(page)
					.getByRole("textbox", { name: "Message", exact: true })
					.fill("Go on");
				llm.reply("Another answer");
				await asidePane(page).getByRole("button", { name: "Send" }).click();
			},
		},
	];
	for (const { name, open, finish } of DIALOGS) {
		for (const from of ["wide", "narrow"] as const) {
			test(`keeps "${name}" and its input from a ${from} screen on`, async ({
				page,
				api,
				llm,
			}) => {
				const [first, second] =
					from === "wide" ? [WIDE, NARROW] : [NARROW, WIDE];
				await page.setViewportSize(first);
				await openAside(page, api, llm);
				await open(page);
				const dialog = page.getByRole("dialog", { name });
				const field = dialog.getByLabel("System prompt");
				await field.click();
				await animationsFinished(dialog);
				await page.keyboard.type("Answer ");

				// It stays on top, with the focus.
				for (const [size, text] of [
					[second, "very "],
					[first, "briefly."],
				] as const) {
					await page.setViewportSize(size);
					await expect(
						page.getByRole("button", {
							name: "Open sidebar",
							includeHidden: true,
						}),
					).toHaveCount(size === WIDE ? 0 : 1);
					await expect(field).toBeFocused();
					await field.click();
					await page.keyboard.press("End");
					await page.keyboard.type(text);
				}
				await expect(field).toHaveValue("Answer very briefly.");

				await finish(page, dialog, llm);
				await expect(
					asideAssistantMessages(page).getByText("Another answer"),
				).toBeVisible();
				expect(JSON.stringify(llm.requestsOf("reply").at(-1)?.body)).toContain(
					"Answer very briefly.",
				);
			});
		}
	}

	test("moves into the sheet once the dialog is closed", async ({
		page,
		api,
		llm,
	}) => {
		await page.setViewportSize(WIDE);
		await openAside(page, api, llm);
		await asidePane(page)
			.getByRole("button", { name: "Generation settings" })
			.click();
		const dialog = page.getByRole("dialog", { name: "Generation settings" });
		await expect(dialog).toBeVisible();
		await page.setViewportSize(NARROW);
		await expect(dialog).toBeInViewport({ ratio: 1 });
		await expect(sheet(page)).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(sheet(page)).toBeVisible();
		await expect(beside(page)).toHaveCount(0);
		await sheet(page).getByRole("button", { name: "Close aside" }).click();
		await expect(sheet(page)).toHaveCount(0);
	});

	test("leaves the field of a dialog alone while a message is edited too", async ({
		page,
		api,
		llm,
	}) => {
		await page.setViewportSize(NARROW);
		await openAside(page, api, llm);
		await asideUserMessages(page).getByRole("button", { name: "Edit" }).click();
		await asidePane(page)
			.getByRole("button", { name: "Generation settings" })
			.click();
		const dialog = page.getByRole("dialog", { name: "Generation settings" });
		const field = dialog.getByLabel("Top K");
		await field.click();
		await page.keyboard.type("4");
		await page.setViewportSize(WIDE);
		await expect(beside(page)).toHaveCount(1);
		await expect(field).toBeFocused();
		// Not over the text, which would be selected had the focus been away.
		await page.keyboard.type("0");
		await expect(field).toHaveValue("40");
	});
});
