import { openDatabase } from "@caw/core";
import type { Locator, Page } from "@playwright/test";
import { createProject, importConversation } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { pngBytes } from "../src/png.ts";
import { asidePane, chooseModel, modelField } from "../src/ui.ts";

const question = (page: Page): Locator =>
	page.getByRole("dialog", { name: "Discard unsaved changes?" });

// The last composer of the page: the aside pane's when it is open.
function lastComposer(page: Page): Locator {
	return page
		.locator("form")
		.filter({
			has: page.getByRole("textbox", { name: "Message", exact: true }),
		})
		.last();
}

const textOf = (form: Locator) =>
	form.getByRole("textbox", { name: "Message", exact: true });

const filesOf = (form: Locator) =>
	form.getByRole("list", { name: "Attachments to send" }).getByRole("listitem");

async function attach(form: Locator, ...names: string[]): Promise<void> {
	await form.getByLabel("Files to attach").setInputFiles(
		names.map((name, i) => ({
			name,
			mimeType: "image/png",
			buffer: pngBytes(20 + i, 20),
		})),
	);
	await expect(filesOf(form)).toHaveText(names);
}

async function openTrash(page: Page): Promise<void> {
	await page.getByRole("link", { name: "Trash", exact: true }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Trash" }),
	).toBeVisible();
}

const PLACES = ["the home page", "a project", "a conversation", "an aside"];

for (const place of PLACES) {
	test(`the files and settings of ${place} stay until they are sent`, async ({
		page,
		api,
		llm,
	}) => {
		const { id: projectId } = await createProject(api, "Garden");
		const { conversationId, messageIds } = await importConversation(api, {
			title: "Ferries",
			activeLeafKey: "answer",
			messages: [
				{ key: "question", role: "user", content: "Question" },
				{ key: "answer", role: "assistant", content: "Answer" },
				{
					key: "aside",
					role: "user",
					content: "Why?",
					aside: { quote: "Answer" },
				},
				{ key: "because", role: "assistant", content: "Because." },
			],
		});
		const path =
			{
				"the home page": "/",
				"a project": `/p/${projectId}`,
				"a conversation": `/c/${conversationId}`,
			}[place] ?? `/c/${conversationId}?aside=${messageIds.because}`;
		const form = lastComposer(page);
		const expectWritten = async () => {
			await expect(textOf(form)).toHaveValue("What are these?");
			await expect(filesOf(form)).toHaveText(["one.png", "two.png"]);
			await expect(filesOf(form).last().locator("img")).toHaveJSProperty(
				"naturalWidth",
				21,
			);
			await expect(form.getByText("other-model")).toBeVisible();
		};
		const expectEmpty = async () => {
			// A conversation goes on with the model of its last reply.
			await expect(form.getByText(/^(fake|other)-model$/)).toBeVisible();
			await expect(
				form.getByRole("button", { name: "Discard settings changes" }),
			).toHaveCount(0);
			await expect(textOf(form)).toHaveValue("");
			await expect(filesOf(form)).toHaveCount(0);
		};

		llm.models = ["fake-model", "other-model"];
		await page.goto(path);
		if (place === "an aside") await expect(asidePane(page)).toBeVisible();
		await textOf(form).fill("What are these?");
		await attach(form, "one.png", "two.png");
		await form.getByRole("button", { name: "Generation settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Generation settings" });
		await chooseModel(page, dialog, "other-model");
		await expect(modelField(dialog)).toHaveText("other-model");
		await dialog.getByRole("button", { name: "Apply" }).click();
		await expect(dialog).toHaveCount(0);

		await openTrash(page);
		await page.goBack();
		await expectWritten();
		await page.reload();
		await expectWritten();

		llm.reply("Two boxes.");
		await form.getByRole("button", { name: "Send" }).click();
		await expect(page.getByText("Two boxes.")).toBeVisible();
		await expect(question(page)).toHaveCount(0);
		const [request] = llm.requestsOf("reply");
		expect(request?.body.model).toBe("other-model");
		expect(
			JSON.stringify(request?.body).match(/data:image\/png/g),
		).toHaveLength(2);

		await openTrash(page);
		await page.goto(path);
		await expectEmpty();
		await page.reload();
		await expectEmpty();
	});
}

test("a restored file that the server has deleted is dropped and told of", async ({
	page,
	server,
}) => {
	await page.goto("/");
	const form = lastComposer(page);
	await textOf(form).fill("Look");
	await attach(form, "gone.png", "kept.png");
	// Shown, and so in the browser's cache.
	const images = filesOf(form).locator("img");
	await expect(images.first()).toHaveJSProperty("naturalWidth", 20);
	const hash = (await images.first().getAttribute("src"))?.split("/").at(-1);
	const { db, close } = openDatabase({ dataDir: server.dataDir });
	try {
		const { changes } = db.$client
			.prepare("DELETE FROM blobs WHERE hash = ?")
			.run(hash);
		expect(changes).toBe(1);
	} finally {
		close();
	}

	await openTrash(page);
	await page.goBack();
	await expect(
		page.getByText('Could not restore the attachment "gone.png"'),
	).toBeVisible();
	await expect(filesOf(form)).toHaveText(["kept.png"]);
	await expect(textOf(form)).toHaveValue("Look");
	await page.reload();
	await expect(filesOf(form)).toHaveText(["kept.png"]);
	await expect(page.getByText(/Could not restore/)).toHaveCount(0);
});

test("a restored file stays when the server cannot be asked about it", async ({
	page,
}) => {
	await page.goto("/");
	const form = lastComposer(page);
	await attach(form, "kept.png");
	await page.route(/\/api\/blobs\//, (route) =>
		route.request().method() === "HEAD" ? route.abort() : route.continue(),
	);
	const failed = page.waitForEvent(
		"requestfailed",
		(request) => request.method() === "HEAD",
	);
	await openTrash(page);
	await page.goBack();
	await failed;
	await expect(filesOf(form)).toHaveText(["kept.png"]);
	await expect(page.getByText(/Could not restore/)).toHaveCount(0);
});

test("the page is left only after a question while a file is uploaded", async ({
	page,
}) => {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(/\/api\/blobs$/, async (route) => {
		await held;
		await route.continue();
	});
	await page.goto("/trash");
	await page.getByRole("link", { name: "New chat" }).click();
	const form = lastComposer(page);
	await textOf(form).fill("Look");
	await attach(form, "slow.png");
	await expect(form.getByLabel("Uploading")).toBeVisible();

	await page.goBack();
	await expect(question(page)).toContainText(
		"Your changes to the attachments being uploaded have not been saved.",
	);
	await question(page).getByRole("button", { name: "Keep editing" }).click();
	await expect(question(page)).toHaveCount(0);
	await expect(page).toHaveURL("/");

	const asked = page.waitForEvent("dialog");
	// It never settles once the user stays.
	void page.evaluate(() => location.reload()).catch(() => {});
	const dialog = await asked;
	expect(dialog.type()).toBe("beforeunload");
	await dialog.dismiss();
	await expect(form.getByLabel("Uploading")).toBeVisible();

	release();
	await expect(form.getByLabel("Uploading")).toHaveCount(0);
	await page.reload();
	await expect(filesOf(form)).toHaveText(["slow.png"]);
	await page.goBack();
	await expect(page).toHaveURL("/trash");
	await expect(question(page)).toHaveCount(0);
	await page.getByRole("link", { name: "New chat" }).click();
	await expect(filesOf(form)).toHaveText(["slow.png"]);
	await expect(textOf(form)).toHaveValue("Look");
});
