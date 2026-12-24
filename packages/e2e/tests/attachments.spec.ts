import type { ContentPart } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import { type ApiClient, importConversation } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { pngBytes } from "../src/png.ts";
import { nextFrames } from "../src/selection.ts";
import {
	asidePane,
	asideUserMessages,
	composer,
	messageBox,
	userMessages,
} from "../src/ui.ts";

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

const LONG_NAMES = [
	"2026-12-01-interview-transcripts-with-the-harbour-master-final-version.md",
	"港の管理人への聞き取り調査の書き起こしと当日の時刻表の写しをまとめた最終版の資料.md",
];

async function storeFile(
	api: ApiClient,
	name: string,
	type: string,
	bytes: Buffer<ArrayBuffer> | string,
): Promise<ContentPart> {
	const file = new File([bytes], name, { type });
	const { hash } = await parseResponse(api.api.blobs.$post({ form: { file } }));
	return { type: "file", blobHash: hash, mediaType: type, filename: name };
}

// What is left or right of `container` among the elements in it.
function sticking(container: Locator): Promise<string[]> {
	return container.evaluate((element) => {
		const bounds = element.getBoundingClientRect();
		return [...element.querySelectorAll("ul, li, a, img, span, button")]
			.filter((child) => {
				const box = child.getBoundingClientRect();
				// Text cut off by an ancestor is measured through that ancestor.
				return (
					child.closest(".truncate") === child.closest("span") &&
					(box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5)
				);
			})
			.map((child) => `${child.tagName} ${child.textContent}`);
	});
}

test("keeps attachments with long names inside the message and the composer", async ({
	page,
	api,
}) => {
	const [english = "", japanese = ""] = LONG_NAMES;
	const long = [
		await storeFile(api, english, "text/markdown", "# Hi"),
		await storeFile(api, japanese, "text/markdown", "# こんにちは"),
	];
	const files = [
		await storeFile(api, "wide.png", "image/png", pngBytes(640, 400)),
		await storeFile(api, "tall.png", "image/png", pngBytes(300, 1200)),
		...long,
		...(await Promise.all(
			Array.from({ length: 8 }, (_, i) =>
				storeFile(api, `note-${i}.txt`, "text/plain", `Note ${i}`),
			),
		)),
	];
	const short = await storeFile(api, "short.txt", "text/plain", "Short");
	const { conversationId, messageIds } = await importConversation(api, {
		title: "Attachments",
		activeLeafKey: "last",
		messages: [
			{ key: "many", role: "user", content: files },
			{ key: "answer", role: "assistant", content: "Read them." },
			{ key: "one", role: "user", content: long.slice(0, 1) },
			{ key: "again", role: "assistant", content: "Read it." },
			{ key: "short", role: "user", content: [short] },
			{ key: "last", role: "assistant", content: "Read that too." },
			{
				key: "aside",
				parentKey: "answer",
				role: "user",
				content: files,
				aside: { quote: "Read them." },
			},
		],
	});

	for (const width of [1280, 390, 320]) {
		await page.setViewportSize({ width, height: 800 });
		// The narrow screen's aside is a sheet, which hides the main thread.
		for (const [path, messages] of [
			[`/c/${conversationId}?aside=${messageIds.aside}`, asideUserMessages],
			[`/c/${conversationId}`, userMessages],
		] as const) {
			await page.goto(path);
			const message = messages(page).first();
			await expect(message.getByRole("img")).toHaveCount(2);
			for (const img of await message.getByRole("img").all()) {
				await expect(img).toHaveJSProperty("complete", true);
			}
			expect(await sticking(message), `${width}px`).toEqual([]);
			for (const name of LONG_NAMES) {
				await expect(message.getByRole("link", { name })).toBeVisible();
			}
			// Whole pictures in their proportions.
			for (const [name, ratio] of [
				["wide.png", 1.6],
				["tall.png", 0.25],
			] as const) {
				const box = await message.getByRole("img", { name }).boundingBox();
				expect(box, `${width}px ${name}`).not.toBeNull();
				expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(ratio, 1);
			}
		}

		// A short name's chip is as wide as its content, at the right.
		const message = userMessages(page).last();
		const article = await message.boundingBox();
		const chip = await message
			.getByRole("link", { name: "short.txt" })
			.boundingBox();
		expect(chip?.width, `${width}px`).toBeLessThan(120);
		expect((chip?.x ?? 0) + (chip?.width ?? 0)).toBeCloseTo(
			(article?.x ?? 0) + (article?.width ?? 0),
			0,
		);
	}
});

test("keeps files to send with long names inside the composers and the editor", async ({
	page,
	api,
}) => {
	const { conversationId, messageIds } = await importConversation(api, {
		title: "Sending",
		activeLeafKey: "answer",
		messages: [
			{ key: "question", role: "user", content: "Hello" },
			{ key: "answer", role: "assistant", content: "Hello there." },
			{
				key: "aside",
				role: "user",
				content: "Really?",
				aside: { quote: "Hello" },
			},
		],
	});
	const files = LONG_NAMES.map((name) => ({
		name,
		mimeType: "text/markdown",
		buffer: Buffer.from(name),
	}));
	const attach = async (form: Locator) => {
		await form.getByLabel("Files to attach").setInputFiles(files);
		await expect(form.getByRole("button", { name: /^Remove / })).toHaveCount(2);
		await expect(form.getByLabel("Uploading")).toHaveCount(0);
		expect(await sticking(form)).toEqual([]);
	};

	await page.setViewportSize({ width: 320, height: 800 });
	await page.goto(`/c/${conversationId}`);
	await attach(composer(page));
	await userMessages(page).getByRole("button", { name: "Edit" }).click();
	await attach(
		userMessages(page)
			.locator("form")
			.filter({ has: page.getByRole("textbox", { name: "Edit message" }) }),
	);
	await page.goto(`/c/${conversationId}?aside=${messageIds.aside}`);
	await attach(
		asidePane(page)
			.locator("form")
			.filter({
				has: page.getByRole("textbox", { name: "Message", exact: true }),
			}),
	);
});
