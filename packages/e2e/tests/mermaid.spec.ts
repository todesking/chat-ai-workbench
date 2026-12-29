import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { recordFrames } from "../src/frames.ts";
import { dragSelect } from "../src/selection.ts";
import {
	asideAssistantMessages,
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

function mermaid(...lines: string[]): string {
	return ["```mermaid", ...lines, "```"].join("\n");
}

// Nodes side by side, about 200px each.
function nodesInRow(count: number): string {
	return mermaid(
		"flowchart LR",
		...Array.from(
			{ length: count - 1 },
			(_, i) =>
				`  N${i}[Step ${i + 1} of the work] --> N${i + 1}[Step ${i + 2} of the work]`,
		),
	);
}

const GANTT = mermaid(
	"gantt",
	"  title Plan",
	"  dateFormat YYYY-MM-DD",
	"  section Build",
	"  Design the storage :a1, 2026-01-01, 30d",
	"  Write the server :after a1, 20d",
);

// How a drawn diagram fits its block: its width, the width it has room for,
// its natural width, its smallest text as shown and how far it scrolls.
function fitOf(diagram: Locator) {
	return diagram.evaluate((block) => {
		const svg = block.querySelector("svg");
		if (svg === null) throw new Error("Not drawn");
		const { width } = svg.getBoundingClientRect();
		const natural = svg.viewBox.baseVal.width;
		const sizes = Array.from(svg.querySelectorAll("text, tspan, p, span"))
			.filter((element) => element.textContent?.trim())
			.map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
		const { paddingLeft, paddingRight } = getComputedStyle(block);
		return {
			width,
			room:
				block.clientWidth -
				Number.parseFloat(paddingLeft) -
				Number.parseFloat(paddingRight),
			natural,
			textSize: (Math.min(...sizes) * width) / natural,
			overflow: block.scrollWidth - block.clientWidth,
		};
	});
}

async function expectScrollsReadably(
	diagram: Locator,
	textSize = 11,
): Promise<void> {
	await expect
		.poll(async () => (await fitOf(diagram)).overflow)
		.toBeGreaterThan(0);
	const fit = await fitOf(diagram);
	expect(fit.width).toBeGreaterThan(fit.room);
	expect(fit.textSize).toBeCloseTo(textSize, 1);
}

async function expectPageFits(page: Page): Promise<void> {
	const overflows = await page.evaluate((thread) => {
		const elements = [
			document.documentElement,
			...document.querySelectorAll(`main, ${thread}`),
		];
		return elements.map((element) => element.scrollWidth - element.clientWidth);
	}, MAIN_THREAD);
	expect(Math.max(...overflows)).toBeLessThanOrEqual(0);
}

// Opens a finished reply with the diagrams.
async function openDiagrams(
	page: Page,
	api: ApiClient,
	llm: FakeLlm,
	diagrams: readonly string[],
): Promise<{ id: string; replyId: string; blocks: Locator }> {
	const { id } = await createConversation(api, { title: "Diagrams" });
	llm.reply(diagrams.join("\n\n"));
	const posted = await sendMessage(api, id, null, "Draw them");
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	const blocks = mainThread(page).locator("[data-mermaid-diagram]");
	await expect(blocks.locator("svg")).toHaveCount(diagrams.length);
	return { id, replyId: postedMessage(posted, "assistant").id, blocks };
}

test("scrolls a diagram too wide to be read when fitted inside its block", async ({
	page,
	api,
	llm,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	const { blocks } = await openDiagrams(page, api, llm, [
		nodesInRow(13),
		GANTT,
	]);
	const wide = blocks.first();
	await expectScrollsReadably(wide);
	// The dates of a Gantt chart are 10px, so it is not shrunk at all.
	await expectScrollsReadably(blocks.last(), 10);
	await expectPageFits(page);

	await test.step("to its end with the wheel", async () => {
		const last = wide.locator(".node").filter({ hasText: "13" });
		await expect(last).toBeAttached();
		await expect(last).not.toBeInViewport();
		await wide.hover();
		await page.mouse.wheel(5000, 0);
		await expect(last).toBeInViewport({ ratio: 1 });
	});

	await test.step("after it is drawn again in the other colors", async () => {
		const id = await wide.locator("svg").getAttribute("id");
		await page.emulateMedia({ colorScheme: "dark" });
		await expect(wide.locator("svg")).not.toHaveAttribute("id", id ?? "");
		await expectScrollsReadably(wide);
	});

	await test.step("after switching to the source and back", async () => {
		const message = assistantMessages(page);
		await message.getByRole("button", { name: "Source" }).first().click();
		await expect(blocks).toHaveCount(1);
		await message.getByRole("button", { name: "Diagram" }).first().click();
		await expect(blocks).toHaveCount(2);
		await expectScrollsReadably(wide);
	});
});

test("fits a diagram to its block while its text stays readable", async ({
	page,
	api,
	llm,
}) => {
	const { id, replyId, blocks } = await openDiagrams(page, api, llm, [
		nodesInRow(4),
		nodesInRow(2),
	]);
	const slightlyWide = blocks.first();
	const small = blocks.last();

	await test.step("shrinking one that is slightly wider", async () => {
		const fit = await fitOf(slightlyWide);
		expect(fit.natural).toBeGreaterThan(fit.room);
		expect(fit.width).toBeCloseTo(fit.room, 0);
		expect(fit.overflow).toBe(0);
		expect(fit.textSize).toBeGreaterThanOrEqual(11);
	});

	await test.step("leaving one that fits at its size", async () => {
		const fit = await fitOf(small);
		expect(fit.width).toBeCloseTo(fit.natural, 0);
		expect(fit.overflow).toBe(0);
	});

	await test.step("scrolling beside the aside pane and in it", async () => {
		llm.reply(nodesInRow(4));
		const aside = await sendAside(api, id, replyId, "Step 1", "Again");
		await waitForConversation(api, id);
		await page.goto(`/c/${id}?aside=${postedMessage(aside, "user").id}`);
		const inPane = asideAssistantMessages(page).locator(
			"[data-mermaid-diagram]",
		);
		await expect(inPane.locator("svg")).toBeVisible();
		await expectScrollsReadably(inPane);
		await expectScrollsReadably(slightlyWide);
		await expectPageFits(page);
	});

	await test.step("scrolling once the screen gets narrow, and back", async () => {
		await page.goto(`/c/${id}`);
		await expect(slightlyWide.locator("svg")).toBeVisible();
		// Between the resize and the next frame, the sidebar still takes its
		// part of the new width.
		const openSidebar = page.getByRole("button", { name: "Open sidebar" });
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(openSidebar).toBeVisible();
		await expectScrollsReadably(slightlyWide);
		await expectPageFits(page);
		await page.setViewportSize({ width: 1280, height: 900 });
		await expect(openSidebar).toBeHidden();
		await expect.poll(async () => (await fitOf(slightlyWide)).overflow).toBe(0);
	});
});
