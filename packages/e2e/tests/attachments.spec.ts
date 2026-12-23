import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../src/fixtures.ts";
import { pngBytes } from "../src/png.ts";
import { nextFrames } from "../src/selection.ts";
import { composer, messageBox, userMessages } from "../src/ui.ts";

// A 2x2 PNG.
const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4z8DA8B+MgBgAHfAD/dPQfSYAAAAASUVORK5CYII=";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

// The parts of the last user message of a chat completions request.
function lastUserParts(body: Record<string, unknown>): unknown[] {
	const messages = Array.isArray(body.messages) ? body.messages : [];
	const last = messages.findLast(
		(message: unknown) => isRecord(message) && message.role === "user",
	);
	return isRecord(last) && Array.isArray(last.content) ? last.content : [];
}

test("sends an attached image to the model and shows its thumbnail", async ({
	page,
	llm,
}) => {
	llm.reply("A small picture.");
	await page.goto("/");
	await composer(page)
		.getByLabel("Files to attach")
		.setInputFiles({
			name: "dot.png",
			mimeType: "image/png",
			buffer: Buffer.from(PNG_BASE64, "base64"),
		});
	const pending = composer(page).getByRole("list", {
		name: "Attachments to send",
	});
	await expect(pending.getByText("dot.png")).toBeVisible();
	await expect(pending.locator("img")).toHaveJSProperty("naturalWidth", 2);
	await messageBox(page).fill("What is this?");
	await composer(page).getByRole("button", { name: "Send" }).click();
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	await expect(page.getByText("A small picture.")).toBeVisible();

	const [request] = llm.requestsOf("reply");
	if (request === undefined) throw new Error("no reply request");
	expect(request.lastUserText).toBe("What is this?");
	expect(lastUserParts(request.body)).toEqual([
		{
			type: "image_url",
			image_url: { url: `data:image/png;base64,${PNG_BASE64}` },
		},
		{ type: "text", text: "What is this?" },
	]);

	const thumbnail = userMessages(page)
		.first()
		.getByRole("img", { name: "dot.png" });
	await expect(thumbnail).toBeVisible();
	await expect(thumbnail).toHaveJSProperty("naturalWidth", 2);
	await expect(thumbnail.locator("xpath=..")).toHaveAttribute(
		"target",
		"_blank",
	);
});

function pendingAttachments(page: Page): Locator {
	return composer(page).getByRole("list", { name: "Attachments to send" });
}

test.describe("pasting", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	// Puts one item on the clipboard, an image with the given texts by media
	// type, as an app that copies both does.
	async function copyImage(
		page: Page,
		texts: Record<string, string> = {},
	): Promise<void> {
		await page.evaluate(
			async ({ base64, texts }) => {
				const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				const item: Record<string, Blob> = {
					"image/png": new Blob([bytes], { type: "image/png" }),
				};
				for (const [type, text] of Object.entries(texts)) {
					item[type] = new Blob([text], { type });
				}
				await navigator.clipboard.write([new ClipboardItem(item)]);
			},
			{ base64: pngBytes(40, 30).toString("base64"), texts },
		);
	}

	// Records the files and types that pastes give the page.
	async function watchPastes(page: Page): Promise<() => Promise<string[]>> {
		await page.evaluate(() => {
			document.addEventListener(
				"paste",
				(event) => {
					const data = event.clipboardData;
					document.body.dataset.pasted = [
						...(data?.types ?? []),
						...[...(data?.files ?? [])].map((file) => file.type),
					].join(" ");
				},
				{ capture: true },
			);
		});
		return async () =>
			(await page.evaluate(() => document.body.dataset.pasted ?? "")).split(
				" ",
			);
	}

	test("attaches a pasted image", async ({ page, llm }) => {
		llm.reply("A gray box.");
		await page.goto("/");
		await copyImage(page);
		await messageBox(page).fill("What is this?");
		await page.keyboard.press("ControlOrMeta+v");

		const item = pendingAttachments(page).getByRole("listitem");
		await expect(item).toHaveCount(1);
		await expect(item.locator("img")).toHaveJSProperty("naturalWidth", 40);
		await expect(messageBox(page)).toHaveValue("What is this?");
		await composer(page).getByRole("button", { name: "Send" }).click();
		await expect(page.getByText("A gray box.")).toBeVisible();
		await expect(userMessages(page).first().getByRole("img")).toHaveJSProperty(
			"naturalWidth",
			40,
		);
		const parts = lastUserParts(llm.requestsOf("reply")[0]?.body ?? {});
		expect(parts).toHaveLength(2);
		expect(JSON.stringify(parts[0])).toContain("data:image/png;base64,");
		expect(parts[1]).toEqual({ type: "text", text: "What is this?" });
	});

	test("pastes the text of cells copied with an image of them", async ({
		page,
	}) => {
		await page.goto("/");
		await copyImage(page, {
			"text/plain": "Name\tCount\nApples\t3",
			"text/html":
				"<table><tr><td>Name</td><td>Count</td></tr><tr><td>Apples</td><td>3</td></tr></table>",
		});
		const pasted = await watchPastes(page);
		await messageBox(page).click();
		await page.keyboard.press("ControlOrMeta+v");
		await expect(messageBox(page)).toHaveValue("Name\tCount\nApples\t3");
		expect(await pasted()).toEqual(
			expect.arrayContaining(["text/plain", "image/png"]),
		);
		await expect(pendingAttachments(page)).toHaveCount(0);
	});
});

test("attaches dropped files and shows where they can be dropped", async ({
	page,
	llm,
}) => {
	llm.reply("Two files.");
	await page.goto("/");
	const form = composer(page);
	const ring = () =>
		form.evaluate((element) => getComputedStyle(element).boxShadow);
	await expect(form).toBeVisible();
	const plain = await ring();
	const files = await page.evaluateHandle((base64) => {
		const data = new DataTransfer();
		const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
		data.items.add(new File([bytes], "box.png", { type: "image/png" }));
		data.items.add(new File(["My notes"], "notes.txt", { type: "text/plain" }));
		return data;
	}, pngBytes(40, 30).toString("base64"));
	const drag = (type: string, target: Locator) =>
		target.dispatchEvent(type, { dataTransfer: files });

	// The ring stays while the files are over the form or anything in it.
	await drag("dragenter", form);
	await expect.poll(ring).not.toBe(plain);
	const highlighted = await ring();
	await drag("dragenter", messageBox(page));
	await drag("dragleave", form);
	await nextFrames(page);
	expect(await ring()).toBe(highlighted);
	await drag("dragleave", messageBox(page));
	await expect.poll(ring).toBe(plain);
	await expect(pendingAttachments(page)).toHaveCount(0);

	await drag("dragenter", messageBox(page));
	await drag("dragover", messageBox(page));
	await expect.poll(ring).toBe(highlighted);
	await drag("drop", messageBox(page));
	await expect.poll(ring).toBe(plain);
	const items = pendingAttachments(page).getByRole("listitem");
	await expect(items).toHaveText(["box.png", "notes.txt"]);
	await expect(items.first().locator("img")).toHaveJSProperty(
		"naturalWidth",
		40,
	);

	await messageBox(page).fill("What are these?");
	await form.getByRole("button", { name: "Send" }).click();
	await expect(page.getByText("Two files.")).toBeVisible();
	await expect(
		userMessages(page).first().getByRole("list", { name: "Attachments" }),
	).toContainText("notes.txt");
	const parts = JSON.stringify(
		lastUserParts(llm.requestsOf("reply")[0]?.body ?? {}),
	);
	expect(parts).toContain("data:image/png;base64,");
	expect(parts).toContain("My notes");
});

test("marks no place to drop for dragged text", async ({ page }) => {
	await page.goto("/");
	const form = composer(page);
	const ring = () =>
		form.evaluate((element) => getComputedStyle(element).boxShadow);
	const plain = await ring();
	const text = await page.evaluateHandle(() => {
		const data = new DataTransfer();
		data.setData("text/plain", "dragged");
		return data;
	});
	await messageBox(page).dispatchEvent("dragenter", { dataTransfer: text });
	await nextFrames(page);
	expect(await ring()).toBe(plain);
});
