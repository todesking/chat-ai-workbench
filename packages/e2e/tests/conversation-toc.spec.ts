import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	importConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import {
	animationsFinished,
	asidePane,
	assistantMessages,
	chooseRegenerate,
	mainThread,
	send,
	userMessages,
} from "../src/ui.ts";

const COUNT = 4;

// A reply with two sections of long paragraphs, the second with a
// subsection.
function reply(n: number): string {
	const paragraph = (i: number) =>
		`Answer ${n}, paragraph ${i}, ${"with enough words to wrap over a few lines of the thread ".repeat(4)}`;
	return [
		`## Part ${n}.1`,
		paragraph(1),
		paragraph(2),
		`## Part ${n}.2`,
		paragraph(3),
		`### Detail ${n}`,
		paragraph(4),
		paragraph(5),
	].join("\n\n");
}

// The conversation's id and its replies' ids.
async function seedConversation(
	api: ApiClient,
	llm: FakeLlm,
): Promise<{ id: string; replyIds: string[] }> {
	const conversation = await createConversation(api, { title: "Long chat" });
	const replyIds: string[] = [];
	let parentId: string | null = null;
	for (let n = 1; n <= COUNT; n++) {
		llm.reply(reply(n));
		const posted = await sendMessage(
			api,
			conversation.id,
			parentId,
			`Question ${n}`,
		);
		parentId = postedMessage(posted, "assistant").id;
		replyIds.push(parentId);
		await waitForConversation(api, conversation.id);
	}
	return { id: conversation.id, replyIds };
}

function tocButton(page: Page): Locator {
	return page.getByRole("button", { name: "Table of contents" });
}

function toc(page: Page): Locator {
	return page.getByRole("navigation", { name: "Table of contents" });
}

function heading(page: Page, name: string): Locator {
	return mainThread(page).getByRole("heading", { name, exact: true });
}

// How far the top of `target` is below the bottom of the thread's sticky
// header.
async function belowHeader(page: Page, target: Locator): Promise<number> {
	const header = await mainThread(page).locator("header").first().boundingBox();
	const box = await target.boundingBox();
	if (header === null || box === null) throw new Error("Not visible");
	return box.y - (header.y + header.height);
}

async function expectJustBelowHeader(page: Page, target: Locator) {
	await expect.poll(() => belowHeader(page, target)).toBeGreaterThanOrEqual(0);
	const offset = await belowHeader(page, target);
	expect(offset).toBeLessThanOrEqual(40);
	await expect(target).toBeInViewport();
}

for (const { layout, viewport, inSheet } of [
	{ layout: "column", viewport: { width: 1280, height: 720 }, inSheet: false },
	{ layout: "sheet", viewport: { width: 390, height: 844 }, inSheet: true },
]) {
	test.describe(`the versions of a reply in the ${layout}`, () => {
		test.use({ viewport });

		test("are counted beside a label that is cut off", async ({
			api,
			llm,
			page,
		}) => {
			const label = "WHAT SHOULD WE KNOW BEFORE WE MOVE HOME?";
			const { conversationId } = await importConversation(api, {
				title: "Moving",
				messages: [
					{ key: "question", role: "user", content: label },
					{ key: "first", role: "assistant", content: "First version." },
					{
						key: "second",
						parentKey: "question",
						role: "assistant",
						content: reply(1),
					},
				],
			});
			await page.goto(`/c/${conversationId}`);
			await expect(heading(page, "Part 1.2")).toBeAttached();
			await tocButton(page).click();
			if (inSheet) {
				await animationsFinished(
					page.getByRole("dialog", { name: "Table of contents" }),
				);
			}

			const expectCount = async (count: number) => {
				const description = `${count} versions of the reply`;
				const entry = toc(page).getByRole("button", {
					name: `${label} ${description}`,
					exact: true,
				});
				await expect(entry).toHaveAttribute("title", label);
				const number = entry.getByTitle(description);
				await expect(number).toBeInViewport({ ratio: 1 });
				const text = entry.getByText(label, { exact: true });
				expect(
					await text.evaluate((e) => e.scrollWidth - e.clientWidth),
				).toBeGreaterThan(0);
				const [entryBox, textBox, numberBox] = await Promise.all(
					[entry, text, number].map((locator) => locator.boundingBox()),
				);
				if (!entryBox || !textBox || !numberBox) throw new Error("Not visible");
				expect(numberBox.x).toBeGreaterThanOrEqual(textBox.x + textBox.width);
				expect(numberBox.x + numberBox.width).toBeLessThanOrEqual(
					entryBox.x + entryBox.width,
				);
				return number;
			};
			const number = await expectCount(2);

			// The number is a part of the entry.
			await number.click();
			await expectJustBelowHeader(page, userMessages(page));

			const stream = llm.replyStream();
			await chooseRegenerate(page, assistantMessages(page).last());
			await stream.request;
			if (inSheet) {
				await tocButton(page).click();
				await animationsFinished(
					page.getByRole("dialog", { name: "Table of contents" }),
				);
			}
			await expectCount(3);
			await stream.send("Third version.");
			await stream.finish();
		});
	});
}

test.describe("the table of contents", () => {
	let id: string;
	let replyIds: string[];

	test.beforeEach(async ({ api, llm }) => {
		({ id, replyIds } = await seedConversation(api, llm));
	});

	test("scrolls the thread to a heading below its header", async ({ page }) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		await expect(tocButton(page)).toHaveAttribute("aria-pressed", "true");

		const entry = toc(page).getByRole("button", {
			name: "Part 2.2",
			exact: true,
		});
		await entry.click();
		await expectJustBelowHeader(page, heading(page, "Part 2.2"));
		await expect(entry).toHaveAttribute("aria-current", "location");

		await toc(page)
			.getByRole("button", { name: "Question 3", exact: true })
			.click();
		const question = userMessages(page).filter({ hasText: "Question 3" });
		await expectJustBelowHeader(page, question);
	});

	for (const colorScheme of ["light", "dark"] as const) {
		test(`shows its button as pressed in the ${colorScheme} scheme`, async ({
			page,
		}) => {
			await page.emulateMedia({ colorScheme });
			await page.goto(`/c/${id}`);
			await expect(tocButton(page)).toHaveAttribute("aria-pressed", "false");
			const background = () =>
				tocButton(page).evaluate(
					(element) => getComputedStyle(element).backgroundColor,
				);
			const released = await background();

			await tocButton(page).click();
			// Away from the button, as hovering has a background of its own.
			await page.mouse.move(0, 0);
			await expect(tocButton(page)).toHaveAttribute("aria-pressed", "true");
			await expect.poll(background).not.toBe(released);
		});
	}

	test("marks the entry being read as the thread scrolls", async ({ page }) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		const current = toc(page).locator('[aria-current="location"]');
		await expect(current).toHaveCount(1);

		await mainThread(page).evaluate((element) => {
			element.scrollTop = 0;
		});
		await expect(current).toHaveText("Question 1");

		await heading(page, "Part 3.1").evaluate((element) =>
			element.scrollIntoView({ block: "start" }),
		);
		await expect(current).toHaveText("Part 3.1");

		await heading(page, "Detail 1").evaluate((element) =>
			element.scrollIntoView({ block: "start" }),
		);
		await expect(current).toHaveText("Detail 1");
	});

	test("opens in a sheet over a shown aside", async ({ api, llm, page }) => {
		llm.reply("About the first part.");
		const aside = await sendAside(
			api,
			id,
			replyIds[0] ?? "",
			"Answer 1, paragraph 1",
			"Explain this",
		);
		const asideId = postedMessage(aside, "user").id;
		await waitForConversation(api, id);

		await page.goto(`/c/${id}?aside=${asideId}`);
		await expect(
			asidePane(page).getByText("About the first part."),
		).toBeVisible();
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await expect(toc(page)).toHaveCount(0);

		await tocButton(page).click();
		const sheet = page.getByRole("dialog", { name: "Table of contents" });
		await expect(sheet).toBeVisible();
		await animationsFinished(sheet);
		await sheet.getByRole("button", { name: "Part 2.2", exact: true }).click();

		await expect(sheet).toHaveCount(0);
		await expectJustBelowHeader(page, heading(page, "Part 2.2"));
		await expect(page).toHaveURL(new RegExp(`aside=${asideId}`));
		await expect(asidePane(page)).toBeVisible();
	});

	test("gains entries while a reply streams without moving what is shown", async ({
		page,
		llm,
	}) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		const stream = llm.replyStream();
		await send(page, "Write more");
		await stream.request;
		const message = assistantMessages(page).last();
		// The thread goes to its end as the sent message and the reply are added,
		// which may be after the request.
		await expect(message).toHaveAttribute("aria-busy", "true");
		const section = (n: number) =>
			`## New ${n}\n\nText ${n}, ${"with enough words to wrap over a few lines of the thread ".repeat(4)}\n\n`;
		const entry = (name: string) =>
			toc(page).getByRole("button", { name, exact: true });

		await test.step("reading elsewhere", async () => {
			await mainThread(page).evaluate((element) => {
				element.scrollTop = 0;
			});
			await expect(entry("Question 1")).toHaveAttribute(
				"aria-current",
				"location",
			);
			const stopRecording = await recordFrames(
				page,
				"nav[aria-label='Table of contents'] ul",
			);
			for (let n = 1; n <= 5; n++) {
				await stream.send(section(n));
				await expect(message).toContainText(`Text ${n},`);
				await expect(entry(`New ${n}`)).toBeAttached();
			}
			const frames = await stopRecording();
			expect(new Set(frames.map((frame) => frame.text)).size).toBeGreaterThan(
				3,
			);
			expect(new Set(frames.map((frame) => frame.top)).size).toBe(1);
			expect(await mainThread(page).evaluate((e) => e.scrollTop)).toBe(0);
			await expect(entry("Question 1")).toHaveAttribute(
				"aria-current",
				"location",
			);
		});

		await test.step("following the reply", async () => {
			await mainThread(page).evaluate((element) => {
				element.scrollTop = element.scrollHeight;
			});
			await expect(entry("Question 1")).not.toHaveAttribute("aria-current");
			const stopRecording = await recordFrames(
				page,
				"nav[aria-label='Table of contents']",
			);
			for (let n = 6; n <= 12; n++) {
				await stream.send(section(n));
				await expect(entry(`New ${n}`)).toBeAttached();
			}
			const current = toc(page).locator('[aria-current="location"]');
			await expect(current).toHaveText(/^New ([6-9]|\d\d)$/);
			await expect(current).toBeInViewport();
			// The list only ever moves on to the later entries.
			const tops = (await stopRecording()).map((frame) => frame.scrollTop);
			expect(tops.at(-1)).toBeGreaterThan(tops[0] ?? 0);
			expect(tops).toEqual(tops.toSorted((a, b) => a - b));
		});
		await stream.finish();
	});

	test("stays at the chosen entry while a reply streams", async ({
		page,
		llm,
	}) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		const stream = llm.replyStream();
		await send(page, "Write more");
		await stream.request;
		const message = assistantMessages(page).last();
		const paragraph = (n: number) =>
			`Text ${n}, ${"with enough words to wrap over a few lines of the thread ".repeat(6)}\n\n`;
		await stream.send(`## New part\n\n${paragraph(1)}${paragraph(2)}`);
		await expect(message).toContainText("Text 2,");
		for (let n = 3; n <= 8; n++) await stream.send(paragraph(n));
		await expect(message).toContainText("Text 8,");

		// One in the reply being written, then one far above it.
		let n = 9;
		for (const name of ["New part", "Part 2.2"]) {
			await toc(page).getByRole("button", { name, exact: true }).click();
			await expectJustBelowHeader(page, heading(page, name));
			const top = await mainThread(page).evaluate((e) => e.scrollTop);
			for (const last = n + 3; n < last; n++) {
				await stream.send(paragraph(n));
				await expect(message).toContainText(`Text ${n},`);
			}
			expect(await mainThread(page).evaluate((e) => e.scrollTop)).toBe(top);
			await expectJustBelowHeader(page, heading(page, name));
		}
		await stream.finish();
		await expect(message).toHaveAttribute("aria-busy", "false");
		await expectJustBelowHeader(page, heading(page, "Part 2.2"));
	});

	test("labels a heading with math as it is rendered", async ({
		page,
		llm,
	}) => {
		await page.goto(`/c/${id}`);
		await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
		await tocButton(page).click();
		llm.reply("## Why $$E=mc^2$$ holds\n\nBecause \\(m\\) is mass.");
		await send(page, "Explain");
		const message = assistantMessages(page).last();
		await expect(message.locator("h2 .katex")).toBeVisible();
		await expect(
			toc(page).getByRole("button", { name: "Why E=mc2 holds", exact: true }),
		).toBeVisible();
		await expect(toc(page)).not.toContainText("mc^2");
	});

	test("leaves the aside beside it as it is when its sheet opens and closes", async ({
		api,
		llm,
		page,
	}) => {
		llm.reply(reply(9));
		const aside = await sendAside(
			api,
			id,
			replyIds[0] ?? "",
			"Answer 1, paragraph 1",
			"Explain this",
		);
		await waitForConversation(api, id);
		await page.goto(`/c/${id}?aside=${postedMessage(aside, "user").id}`);
		const pane = asidePane(page);
		await expect(pane.getByRole("heading", { name: "Part 9.2" })).toBeVisible();
		await pane.evaluate((element) => {
			element.scrollTop = 150;
		});
		const paneState = async () => ({
			box: await page.locator("aside[aria-label='Aside']").boundingBox(),
			scrollTop: await page
				.locator("aside[aria-label='Aside']")
				.evaluate((element) => element.scrollTop),
		});
		const before = await paneState();
		expect(before.scrollTop).toBe(150);

		const sheet = page.getByRole("dialog", { name: "Table of contents" });
		for (const close of [
			() => page.keyboard.press("Escape"),
			() => sheet.getByRole("button", { name: "Close" }).click(),
			() =>
				sheet.getByRole("button", { name: "Part 2.2", exact: true }).click(),
		]) {
			await tocButton(page).click();
			await expect(sheet).toBeVisible();
			await animationsFinished(sheet);
			expect(await paneState()).toEqual(before);
			await close();
			await expect(sheet).toHaveCount(0);
			await expect(pane).toBeVisible();
			expect(await paneState()).toEqual(before);
		}
	});

	test("closes its sheet when the width crosses the wide layout's", async ({
		api,
		llm,
		page,
	}) => {
		llm.reply("About the first part.");
		const aside = await sendAside(
			api,
			id,
			replyIds[0] ?? "",
			"Answer 1, paragraph 1",
			"Explain this",
		);
		await waitForConversation(api, id);
		await page.goto(`/c/${id}?aside=${postedMessage(aside, "user").id}`);
		await expect(
			asidePane(page).getByText("About the first part."),
		).toBeVisible();
		const sheet = page.getByRole("dialog", { name: "Table of contents" });
		await tocButton(page).click();
		await expect(sheet).toBeVisible();

		await page.setViewportSize({ width: 1023, height: 720 });
		await expect(sheet).toHaveCount(0);
		await expect(
			page.getByRole("dialog", { name: "Aside", exact: true }),
		).toBeVisible();
		await page.setViewportSize({ width: 1024, height: 720 });
		await expect(
			page.getByRole("complementary", { name: "Aside" }),
		).toBeVisible();
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(tocButton(page)).toHaveAttribute("aria-pressed", "false");

		// Likewise the sheet of a narrow screen without an aside.
		await page.getByRole("button", { name: "Close aside" }).click();
		await page.setViewportSize({ width: 1023, height: 720 });
		await tocButton(page).click();
		await expect(sheet).toBeVisible();
		await page.setViewportSize({ width: 1024, height: 720 });
		await expect(sheet).toHaveCount(0);
		await page.setViewportSize({ width: 1023, height: 720 });
		await expect(tocButton(page)).toBeVisible();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	});

	test.describe("on a narrow screen", () => {
		test.use({ viewport: { width: 600, height: 900 } });

		test("opens in a sheet that closes on choosing an entry", async ({
			page,
		}) => {
			await page.goto(`/c/${id}`);
			await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
			await expect(toc(page)).toHaveCount(0);

			await tocButton(page).click();
			const sheet = page.getByRole("dialog", { name: "Table of contents" });
			await expect(sheet).toBeVisible();
			await animationsFinished(sheet);
			await sheet
				.getByRole("button", { name: "Part 1.2", exact: true })
				.click();

			await expect(sheet).toHaveCount(0);
			await expectJustBelowHeader(page, heading(page, "Part 1.2"));
		});

		test("leaves the thread where it is when its sheet is closed", async ({
			page,
		}) => {
			await page.goto(`/c/${id}`);
			await expect(heading(page, `Part ${COUNT}.2`)).toBeAttached();
			await heading(page, "Part 2.2").evaluate((element) =>
				element.scrollIntoView({ block: "center" }),
			);
			const thread = page.locator("section[aria-label='Main thread']");
			const before = await thread.evaluate((e) => e.scrollTop);
			expect(before).toBeGreaterThan(100);

			const sheet = page.getByRole("dialog", { name: "Table of contents" });
			for (const close of [
				() => page.keyboard.press("Escape"),
				() => sheet.getByRole("button", { name: "Close" }).click(),
				// Beside the sheet.
				() => page.mouse.click(20, 450),
			]) {
				await tocButton(page).click();
				await expect(sheet).toBeVisible();
				await animationsFinished(sheet);
				await close();
				await expect(sheet).toHaveCount(0);
				expect(await thread.evaluate((e) => e.scrollTop)).toBe(before);
			}
		});
	});
});
