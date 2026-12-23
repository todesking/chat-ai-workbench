import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { dragSelect } from "../src/selection.ts";
import {
	asideDraftText,
	asideMessageBox,
	askButton,
	assistantMessages,
	mainThread,
	send,
} from "../src/ui.ts";

const MAIN_THREAD = "section[aria-label='Main thread']";

test("draws a Mermaid block once it is closed and switches to its source", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Draw it");
	await reply.request;

	const message = assistantMessages(page).last();
	await reply.send(
		"Here it is:\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n",
	);
	await expect(
		message.getByText("Diagram (waiting for the end of the block)…"),
	).toBeVisible();
	const diagram = message.locator("[data-mermaid-diagram] svg");
	await expect(diagram).toHaveCount(0);

	await reply.send("```\n\nThat is all.");
	await expect(message.getByText("That is all.")).toBeVisible();
	await expect(diagram).toBeVisible();
	await expect(diagram).toContainText("Start");
	await expect(diagram).toContainText("Finish");
	await reply.finish();
	await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
	await expect(diagram).toBeVisible();

	await message.getByRole("button", { name: "Source" }).click();
	await expect(diagram).toHaveCount(0);
	await expect(message.locator("pre code")).toContainText(
		"A[Start] --> B[Finish]",
	);
	await message.getByRole("button", { name: "Diagram" }).click();
	await expect(diagram).toBeVisible();
});

function paragraphs(prefix: string, count: number): string {
	return Array.from(
		{ length: count },
		(_, i) => `${prefix} ${i + 1} with words to read.\n\n`,
	).join("");
}

test("keeps the thread's position when a diagram replaces its placeholder", async ({
	page,
	llm,
}) => {
	const diagram =
		"```mermaid\nflowchart TD\n  A --> B\n  B --> C\n  C --> D\n  D --> E\n";
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Draw it");
	const main = mainThread(page);
	const message = assistantMessages(page).last();
	const placeholder = message.getByText(
		"Diagram (waiting for the end of the block)…",
	);
	const drawn = message.locator("[data-mermaid-diagram] svg");
	await reply.send(`${paragraphs("Intro", 25)}${diagram}`);
	await expect(placeholder).toBeVisible();

	await test.step("while reading above it", async () => {
		const box = await main.boundingBox();
		if (box === null) throw new Error("Not visible");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
		const bottom = await main.evaluate((e) => e.scrollTop);
		await page.mouse.wheel(0, -150);
		await expect
			.poll(() => main.evaluate((e) => e.scrollTop))
			.toBeLessThanOrEqual(bottom - 150);
		await expect(placeholder).toBeInViewport();
		const stopRecording = await recordFrames(page, MAIN_THREAD);
		await reply.send("```\n\nAfter the first.\n\n");
		await expect(drawn).toHaveCount(1);
		await expect(message).toContainText("After the first.");
		const frames = await stopRecording();
		expect(frames.length).toBeGreaterThan(1);
		expect(new Set(frames.map((frame) => frame.scrollTop)).size).toBe(1);
	});

	await test.step("while following the reply", async () => {
		await page.mouse.wheel(0, 5000);
		const fromEnd = () =>
			main.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
		await expect.poll(fromEnd).toBeLessThanOrEqual(2);
		await reply.send(diagram);
		await expect(placeholder).toBeVisible();
		await expect.poll(fromEnd).toBeLessThanOrEqual(2);
		const stopRecording = await recordFrames(page, MAIN_THREAD);
		await reply.send("```\n\nAfter the second.\n\n");
		await expect(drawn).toHaveCount(2);
		await expect.poll(fromEnd).toBeLessThanOrEqual(2);
		const tops = (await stopRecording()).map((frame) => frame.scrollTop);
		expect(tops.at(-1)).toBeGreaterThan(tops[0] ?? 0);
		expect(tops).toEqual(tops.toSorted((a, b) => a - b));
	});
	await reply.finish();
});

const FLOWCHART = "```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n```";

// Opens a finished reply with `FLOWCHART` and returns its drawn diagram.
async function openDiagram(
	page: Page,
	api: ApiClient,
	llm: FakeLlm,
): Promise<Locator> {
	const conversation = await createConversation(api, { title: "Diagrams" });
	llm.reply(`Before it.\n\n${FLOWCHART}\n\nAfter it.`);
	await sendMessage(api, conversation.id, null, "Draw it");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const diagram = assistantMessages(page).locator("[data-mermaid-diagram]");
	await expect(diagram.locator("svg")).toBeVisible();
	return diagram;
}

test("draws a diagram again when the color scheme changes", async ({
	page,
	api,
	llm,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	const diagram = await openDiagram(page, api, llm);
	const nodeFill = () =>
		diagram
			.locator(".node rect")
			.first()
			.evaluate((element) => getComputedStyle(element).fill);
	const light = await nodeFill();

	await page.emulateMedia({ colorScheme: "dark" });
	await expect.poll(nodeFill).not.toBe(light);
	await expect(diagram).toContainText("Finish");

	await page.emulateMedia({ colorScheme: "light" });
	await expect.poll(nodeFill).toBe(light);
});

test("quotes the whole block of a selection in a diagram", async ({
	page,
	api,
	llm,
}) => {
	const diagram = await openDiagram(page, api, llm);
	await dragSelect(page, diagram, "Start", "Finish");
	await askButton(page).click();
	await expect(asideMessageBox(page)).toHaveValue(asideDraftText(FLOWCHART));
});
