import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TITLE_REQUEST } from "@caw/core/testing";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig, MODEL, PROVIDER } from "../src/server.ts";
import {
	animationsFinished,
	assistantMessages,
	chooseModel,
	chooseRegenerate,
	mainThread,
	openGenerationDetails,
	openGenerationsPanel,
} from "../src/ui.ts";

// The value of a field (`dt` / `dd` pair) of the generation overview.
function field(scope: Locator, label: string): Locator {
	return scope
		.getByRole("term")
		.filter({ hasText: new RegExp(`^${label}$`) })
		.locator("xpath=following-sibling::dd[1]");
}

// What the Steps tab tells beside a heading of the step (Input, Output):
// the tokens, with notes on the estimates.
function stepTokens(scope: Locator, heading: string): Locator {
	return scope
		.getByRole("heading", { name: heading, exact: true, level: 3 })
		.locator("xpath=following-sibling::p[1]");
}

// The estimated tokens beside a heading of the input or the output.
function tokensBeside(heading: Locator): Locator {
	return heading.locator("xpath=following-sibling::span[1]");
}

function generationTable(page: Page): Locator {
	return page.getByRole("table", { name: "Generations" });
}

// The table's rows without the header row.
function generationRows(page: Page): Locator {
	return generationTable(page).locator("tbody").getByRole("row");
}

// A conversation (titled `title`, or untitled to have a title generated)
// whose "Question" got `reply`, opened at it; returns the conversation and
// the reply's generation id.
async function openAnswered(
	page: Page,
	api: ApiClient,
	llm: FakeLlm,
	{ reply = "Answer one", title }: { reply?: string; title?: string } = {},
) {
	const conversation = await createConversation(
		api,
		title === undefined ? {} : { title },
	);
	llm.reply(reply);
	await sendMessage(api, conversation.id, null, "Question");
	const saved = await waitForConversation(api, conversation.id);
	const answer = saved.messages.find((m) => m.role === "assistant");
	if (answer?.generation == null) throw new Error("No generation");
	await page.goto(`/c/${conversation.id}`);
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	return { conversation, generationId: answer.generation.id };
}

test("updates the details of a running generation", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Running" });
	const stream = llm.replyStream();
	await sendMessage(api, conversation.id, null, "Question");
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await stream.send("Partial,");
	await expect(reply.getByText("Partial,")).toBeVisible();

	const details = await openGenerationDetails(page, reply);
	await expect(field(details, "Status")).toHaveText("Running");
	await expect(
		details.getByRole("region", { name: "Usage" }).getByText("Not reported."),
	).toBeVisible();
	await details.getByRole("tab", { name: "Steps" }).click();
	await expect(details.getByText(/^The generation is running\./)).toBeVisible();
	// Without reported tokens yet, the tokenizer's counts as they are.
	await expect(stepTokens(details, "Input")).toHaveText(
		/^\d+ tokens? · estimated with a generic tokenizer$/,
	);

	await stream.send(" then finished.");
	await stream.finish();
	await expect(details.getByRole("list", { name: "Output" })).toContainText(
		"Partial, then finished.",
	);
	// Fetched again once the call ended, scaled to the reported tokens.
	await expect(stepTokens(details, "Input")).toHaveText("1 token");
	await expect(stepTokens(details, "Output")).toHaveText("1 token");
	await details.getByRole("tab", { name: "Overview" }).click();
	await expect(field(details, "Status")).toHaveText("Complete");
	await expect(field(details, "Finish reason")).toHaveText("stop");
	const usage = details.getByRole("region", { name: "Usage" });
	await expect(field(usage, "Input tokens")).toHaveText("1");
	await expect(field(usage, "Output tokens")).toHaveText("1");
});

test.describe("with an API key that takes time", () => {
	// The key command waits for this file, which holds the generation before
	// its first LLM call.
	const keyPath = join(tmpdir(), `caw-e2e-key-${process.pid}`);

	test.afterEach(() => rmSync(keyPath, { force: true }));

	useServerConfig((llmURL) => {
		const config = e2eConfig(llmURL);
		return {
			...config,
			providers: {
				[PROVIDER]: {
					type: "openai-compatible",
					baseURL: llmURL,
					apiKey: {
						command: [
							"/bin/sh",
							"-c",
							'until [ -s "$0" ]; do sleep 0.05; done; cat "$0"',
							keyPath,
						],
					},
				},
			},
			presets: config.presets.map((preset) => ({
				...preset,
				settings: { ...preset.settings, tools: { web_fetch: {} } },
			})),
		};
	});

	test("follows a running generation's steps from before the first LLM call", async ({
		page,
		api,
		llm,
		site,
	}) => {
		site.page("/notes.txt", "Page text", "text/plain");
		const conversation = await createConversation(api, { title: "Steps" });
		const first = llm.replyStream();
		const second = llm.replyStream();
		await sendMessage(api, conversation.id, null, "Question");
		await page.goto(`/c/${conversation.id}`);
		const details = await openGenerationDetails(
			page,
			assistantMessages(page).first(),
		);
		await details.getByRole("tab", { name: "Steps" }).click();
		const waiting = details.getByText(
			"The first LLM call has not started yet.",
		);
		await expect(waiting).toBeVisible();
		await expect(details.getByRole("tab", { name: "Raw data" })).toHaveCount(0);
		expect(llm.requestsOf("reply")).toHaveLength(0);

		writeFileSync(keyPath, "key\n");
		await first.request;
		const input = details.getByRole("list", { name: "Input" });
		await expect(input).toContainText("Question");
		await expect(waiting).toHaveCount(0);

		// The raw data has the chunks saved so far each time it is opened.
		const chunks = details
			.getByRole("list", { name: "Response chunks" })
			.getByRole("listitem");
		let count = 0;
		for (const text of ["one", "two", "three"]) {
			await first.send(text);
			await expect(async () => {
				await details.getByRole("tab", { name: "Step", exact: true }).click();
				await expect(input).toBeVisible();
				await details.getByRole("tab", { name: "Raw data" }).click();
				await expect(chunks.last()).toContainText(`"${text}"`, {
					timeout: 500,
				});
			}).toPass();
			const shown = await chunks.count();
			expect(shown).toBeGreaterThan(count);
			await expect(
				details.getByRole("heading", { name: `Response chunks (${shown})` }),
			).toBeVisible();
			count = shown;
		}

		// The next call is added to the steps to choose from, and followed.
		const picker = details.getByRole("combobox", { name: "Step" });
		await expect(picker).toHaveCount(0);
		await first.toolCall({
			name: "web_fetch",
			arguments: { url: site.url("/notes.txt") },
		});
		await first.finish("tool_calls");
		await second.send("Partial answer");
		await expect(picker).toHaveText("Step 2 · running");
		await expect(chunks.last()).toContainText('"Partial answer"');
		await picker.click();
		await expect(page.getByRole("option")).toHaveText([
			"Step 1 · tool-calls",
			"Step 2 · running",
		]);
		await page.getByRole("option", { name: "Step 1 · tool-calls" }).click();
		await expect(chunks.last()).toContainText("[DONE]");

		await second.finish();
		await expect(picker).toHaveText("Step 1 · tool-calls");
		await picker.click();
		await expect(page.getByRole("option")).toHaveText([
			"Step 1 · tool-calls",
			"Step 2 · stop",
		]);
	});
});

test.describe("the details panel", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("copies the snapshot JSON and opens the details in a page", async ({
		page,
		api,
		llm,
	}) => {
		const { generationId } = await openAnswered(page, api, llm);
		const details = await openGenerationDetails(
			page,
			assistantMessages(page).first(),
		);
		await expect(details.getByText(generationId)).toBeVisible();

		await details.getByRole("button", { name: "Copy Snapshot JSON" }).click();
		await expect(page.getByText("Copied to the clipboard")).toBeVisible();
		const copied: unknown = JSON.parse(
			await page.evaluate(() => navigator.clipboard.readText()),
		);
		expect(copied).toMatchObject({
			id: generationId,
			status: "complete",
			purpose: "reply",
		});

		await details.getByRole("link", { name: "Open in page" }).click();
		await expect(page).toHaveURL(`/generations/${generationId}`);
		await expect(details).toBeHidden();
		await expect(
			page.getByRole("heading", { name: "Generation", level: 1 }),
		).toBeVisible();
		await expect(page.getByText(generationId)).toBeVisible();
		await expect(field(page.locator("main"), "Status")).toHaveText("Complete");
	});
});

test("fills a narrow screen with the sheet of the generation details", async ({
	page,
	api,
	llm,
}) => {
	await openAnswered(page, api, llm, { title: "Widths" });
	const sheet = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	// The screen's width to the sheet's: the whole of a narrow screen, else
	// three quarters up to the sheet's widest.
	for (const [screen, width] of [
		[390, 390],
		[700, 525],
		[1280, 672],
	] as const) {
		await page.setViewportSize({ width: screen, height: 844 });
		await animationsFinished(sheet);
		await expect
			.poll(async () => (await sheet.boundingBox())?.width)
			.toBe(width);
	}
});

test("wraps a long error message within the attempts table", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await createConversation(api, { title: "Failed" });
	llm.replyError(400, `Request failed: req_${"0123456789abcdef".repeat(12)}`);
	await sendMessage(api, id, null, "Question");
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	const details = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	const table = details.getByRole("table", { name: "Attempts" });
	// The width the table sticks out of its container by.
	const overflow = () =>
		table.evaluate(
			(element) =>
				element.scrollWidth - (element.parentElement?.clientWidth ?? 0),
		);
	await animationsFinished(details);
	await expect.poll(overflow).toBeLessThanOrEqual(0);

	// On a narrow screen the column keeps a readable width and the table
	// scrolls instead.
	await page.setViewportSize({ width: 390, height: 844 });
	const error = table.getByRole("cell").last();
	await expect.poll(overflow).toBeGreaterThan(0);
	await expect
		.poll(async () => (await error.boundingBox())?.width)
		.toBeGreaterThanOrEqual(192);

	await page.setViewportSize({ width: 1280, height: 900 });
	await details.getByRole("link", { name: "Open in page" }).click();
	await expect(details).toBeHidden();
	const onPage = page.locator("main").getByRole("table", { name: "Attempts" });
	await expect
		.poll(() =>
			onPage.evaluate(
				(element) =>
					element.scrollWidth - (element.parentElement?.clientWidth ?? 0),
			),
		)
		.toBeLessThanOrEqual(0);
});

test("shows the outputs of replies and title generations", async ({
	page,
	api,
	llm,
}) => {
	llm.title("Logged title");
	const { conversation, generationId } = await openAnswered(page, api, llm, {
		reply: "Logged answer",
	});
	await waitForConversation(api, conversation.id, (c) => c.title !== null);

	const sheet = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	await sheet.getByRole("tab", { name: "Steps" }).click();
	await expect(sheet.getByRole("list", { name: "Output" })).toHaveText(
		/Logged answer/,
	);
	await page.keyboard.press("Escape");
	await expect(sheet).toBeHidden();

	await page.goto(`/generations/${generationId}`);
	const main = page.locator("main");
	await main.getByRole("tab", { name: "Steps" }).click();
	await expect(main.getByRole("list", { name: "Output" })).toHaveText(
		/Logged answer/,
	);

	await page.goto("/generations?purpose=title");
	await expect(generationRows(page)).toHaveCount(1);
	await generationRows(page).first().getByRole("link").click();
	await expect(page).toHaveURL(/\/generations\/[^/?]+$/);
	await expect(field(main, "Purpose")).toHaveText("Title");
	await main.getByRole("tab", { name: "Steps" }).click();
	await expect(main.getByRole("list", { name: "Output" })).toHaveText(
		/Logged title/,
	);
});

test("shows what the first LLM call of a reply and of a title generation gave the model", async ({
	page,
	api,
	llm,
}) => {
	const project = await parseResponse(
		api.api.projects.$post({
			json: { name: "Garden", instructions: "Answer like a gardener." },
		}),
	);
	await parseResponse(
		api.api.projects[":id"].documents.$post({
			param: { id: project.id },
			json: { name: "Notes", text: "Water in the morning." },
		}),
	);
	const conversation = await createConversation(api, {
		projectId: project.id,
	});
	llm.reply("Prune in winter");
	llm.title("Pruning");
	await sendMessage(api, conversation.id, null, "When to prune?");
	await waitForConversation(api, conversation.id, (c) => c.title !== null);
	await page.goto(`/c/${conversation.id}`);

	const details = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	await details.getByRole("tab", { name: "Steps" }).click();
	const input = details.getByRole("list", { name: "Input" });
	const system = input.getByRole("listitem").filter({
		has: page.getByRole("heading", { name: "System", exact: true }),
	});
	await expect(system.getByRole("heading", { level: 4 })).toHaveText([
		"Project name",
		"Project instructions",
		"Project documents",
		"Citations",
	]);
	await expect(system).toContainText("Garden");
	await expect(system).toContainText("Answer like a gardener.");
	await expect(system).toContainText(": Notes (");
	await expect(
		input.getByRole("heading", { name: "Tools", exact: true }),
	).toBeVisible();
	await expect(input).toContainText("search_project_documents");
	await expect(input).toContainText("When to prune?");
	// The fake LLM reports 1 input and 1 output token, which the estimates of
	// the elements are scaled to.
	await expect(stepTokens(details, "Input")).toHaveText("1 token");
	await expect(stepTokens(details, "Output")).toHaveText("1 token");
	await expect(
		tokensBeside(system.getByRole("heading", { name: "System", exact: true })),
	).toHaveText(/^\d+ tokens?/);
	await expect(
		tokensBeside(input.getByRole("heading", { name: "User", exact: true })),
	).toHaveText(/^\d+ tokens?/);
	await expect(
		details.getByRole("list", { name: "Output" }).getByRole("listitem"),
	).toHaveText(["Prune in winter"]);
	await page.keyboard.press("Escape");
	await expect(details).toBeHidden();

	await page.goto("/generations?purpose=title");
	await generationRows(page).first().getByRole("link").click();
	const main = page.locator("main");
	await expect(field(main, "Purpose")).toHaveText("Title");
	await main.getByRole("tab", { name: "Steps" }).click();
	const titleInput = main.getByRole("list", { name: "Input" });
	await expect(titleInput).toContainText("When to prune?");
	await expect(titleInput).toContainText("Prune in winter");
	await expect(
		titleInput.getByRole("region", { name: "Added by the app" }),
	).toContainText(TITLE_REQUEST);
});

test("shows the settings diffs against the preset and the previous reply", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Diffs" });
	llm.reply("First answer");
	const first = await sendMessage(api, conversation.id, null, "Question 1", {
		system: "Be brief.\nAnswer in English.",
		params: { temperature: 0.7 },
	});
	const firstUserId = postedMessage(first, "user").id;
	const firstSaved = await waitForConversation(api, conversation.id);
	const firstReply = firstSaved.messages.find(
		(m) => m.role === "assistant" && m.parentId === firstUserId,
	);
	if (firstReply?.generation == null) throw new Error("No first reply");
	llm.reply("Second answer");
	await sendMessage(api, conversation.id, firstReply.id, "Question 2", {
		params: { temperature: 0.2 },
	});
	await waitForConversation(api, conversation.id);

	await page.goto(`/c/${conversation.id}`);
	await expect(assistantMessages(page)).toHaveCount(2);
	await expect(assistantMessages(page).last()).toHaveAttribute(
		"aria-busy",
		"false",
	);

	let details = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	const preset = field(details, "Preset");
	await expect(preset).toContainText("Modified");
	await preset.getByRole("button", { name: "View diff" }).click();
	await expect(details.getByRole("tab", { name: "Diff" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(
		details.getByText('Compared with the current values of preset "Fake".'),
	).toBeVisible();
	const presetRows = details
		.getByRole("table", { name: "Settings differences" })
		.locator("tbody")
		.getByRole("row");
	await expect(presetRows).toHaveCount(1);
	await expect(presetRows.first().getByRole("cell")).toHaveText([
		"params.temperature",
		"Added",
		"Unset",
		"0.7",
	]);
	const promptDiff = details.getByRole("region", {
		name: "System prompt differences",
	});
	await expect(promptDiff.locator("ins")).toHaveText([
		"Be brief.",
		"Answer in English.",
	]);
	await expect(promptDiff.locator("del")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(details).toBeHidden();

	details = await openGenerationDetails(page, assistantMessages(page).last());
	await details.getByRole("tab", { name: "Diff" }).click();
	await details.getByRole("combobox", { name: "Compare with" }).click();
	await page.getByRole("option", { name: "Previous reply" }).click();
	const previousRows = details
		.getByRole("table", { name: "Settings differences" })
		.locator("tbody")
		.getByRole("row");
	await expect(previousRows).toHaveCount(1);
	await expect(previousRows.first().getByRole("cell")).toHaveText([
		"params.temperature",
		"Changed",
		"0.7",
		"0.2",
	]);
	await expect(
		details.getByRole("region", { name: "System prompt" }),
	).toContainText("No differences.");
	await details.getByRole("link", { name: "previous reply" }).click();
	await expect(page).toHaveURL(`/generations/${firstReply.generation.id}`);
});

test("shows only what was changed since the previous version of a reply", async ({
	page,
	api,
	llm,
}) => {
	llm.models = [MODEL, "other-model"];
	const conversation = await createConversation(api, { title: "Versions" });
	llm.reply("First answer");
	await sendMessage(api, conversation.id, null, "Question", {
		system: "Be brief.\nAnswer in English.",
		params: { temperature: 0.7 },
	});
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(reply).toHaveAttribute("aria-busy", "false");

	await chooseRegenerate(page, reply, "Regenerate with changes…");
	const dialog = page.getByRole("dialog", { name: "Regenerate with changes" });
	await chooseModel(page, dialog, "other-model");
	await dialog
		.getByLabel("System prompt")
		.fill("Be brief.\nAnswer in Japanese.");
	llm.reply("Second answer");
	await dialog.getByRole("button", { name: "Regenerate" }).click();
	await expect(reply.getByText("Second answer")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");

	const details = await openGenerationDetails(page, reply);
	await details.getByRole("tab", { name: "Diff" }).click();
	await details.getByRole("combobox", { name: "Compare with" }).click();
	await page.getByRole("option", { name: "Previous version" }).click();
	const rows = details
		.getByRole("table", { name: "Settings differences" })
		.locator("tbody")
		.getByRole("row");
	await expect(rows).toHaveCount(1);
	await expect(rows.getByRole("cell")).toHaveText([
		"model",
		"Changed",
		`"${MODEL}"`,
		'"other-model"',
	]);
	const prompt = details.getByRole("region", {
		name: "System prompt differences",
	});
	await expect(prompt.locator("del")).toHaveText(["Answer in English."]);
	await expect(prompt.locator("ins")).toHaveText(["Answer in Japanese."]);
});

test.describe("with long names in the list", () => {
	const LONG_MODEL =
		"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";

	test("shows the columns there is room for without scrolling sideways", async ({
		page,
		api,
		llm,
	}) => {
		llm.usage = () => ({ prompt_tokens: 1_234_567, completion_tokens: 98_765 });
		const { id } = await createConversation(api, {
			title: "How do the ferries run in the rainy season? ".repeat(3),
		});
		llm.reply("The ferries leave at seven in the morning. ".repeat(6));
		await sendMessage(api, id, null, "Question", { model: LONG_MODEL });
		await waitForConversation(api, id);
		await page.goto("/generations");
		const table = generationTable(page);
		const row = generationRows(page).first();
		const model = row.getByRole("button", { name: LONG_MODEL });

		const phone = ["Started", "Status", "Conversation"];
		const small = ["Started", "Status", "Model", "Conversation"];
		const medium = [
			"Started",
			"Status",
			"Purpose",
			"Model",
			"Conversation",
			"Duration",
		];
		const wide = [
			"Started",
			"Status",
			"Purpose",
			"Model",
			"Conversation",
			"Tokens",
			"Duration",
			"Output",
		];
		const all = [...wide.slice(0, -1), "Attempts", "Output"];
		for (const [width, columns] of [
			[390, phone],
			[768, small],
			[1000, medium],
			[1280, wide],
			[1920, all],
		] as const) {
			await test.step(`${width}px`, async () => {
				await page.setViewportSize({ width, height: 900 });
				await expect(table.getByRole("columnheader")).toHaveText(columns);
				await expect(row.getByRole("cell")).toHaveCount(columns.length);
				await expect
					.poll(() =>
						table.evaluate(
							(element) =>
								element.scrollWidth - (element.parentElement?.clientWidth ?? 0),
						),
					)
					.toBeLessThanOrEqual(0);
				// One line of text.
				expect((await row.boundingBox())?.height).toBeLessThan(48);
				if (width === 390) return;
				// The provider's short name is whole beside the model's.
				const [name, provider] = await model
					.locator("span")
					.evaluateAll((spans) =>
						spans.map((span) => span.scrollWidth <= span.clientWidth),
					);
				expect(name).toBe(false);
				expect(provider).toBe(true);
			});
		}

		// Enough of the output to tell what it is about, and more of all the
		// names on a large screen.
		const output = row.getByRole("cell").last();
		const widthOf = async (cell: Locator) =>
			(await cell.boundingBox())?.width ?? 0;
		expect(await widthOf(output)).toBeGreaterThan(320);
		expect(await widthOf(model)).toBeGreaterThan(256);
		await page.setViewportSize({ width: 1280, height: 900 });
		await expect(table.getByRole("columnheader")).toHaveText(wide);
		expect(await widthOf(output)).toBeGreaterThan(160);
	});
});

test("changes a listed generation's status when it finishes", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Listed" });
	const stream = llm.replyStream();
	await sendMessage(api, conversation.id, null, "Question");
	await stream.request;
	await page.goto("/generations?purpose=reply");
	const row = generationRows(page);
	await expect(row).toHaveCount(1);
	await expect(row.getByRole("cell").nth(1)).toHaveText("Running");

	await stream.send("Done");
	await stream.finish();
	await expect(row.getByRole("cell").nth(1)).toHaveText("Complete");
	await expect(row.getByRole("cell").last()).toHaveText("Done");
});

test("does not open a generation when its menus or text are used", async ({
	page,
	api,
	llm,
}) => {
	const { conversation, generationId } = await openAnswered(page, api, llm, {
		reply: "A reply long enough to be selected by dragging over it",
		title: "Logs",
	});
	await page.goto("/generations?purpose=reply");
	const row = generationRows(page).first();
	const listURL = /\/generations\?purpose=reply$/;
	const menuButton = row.getByRole("button", { name: "Logs" });
	const openConversation = page.getByRole("menuitem", {
		name: "Open conversation",
	});
	// Taken while no menu hides the table from the accessibility tree.
	const box = await row.getByRole("cell").last().boundingBox();
	if (box === null) throw new Error("No output cell");

	await menuButton.click();
	await expect(openConversation).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(openConversation).toBeHidden();
	await expect(page).toHaveURL(listURL);

	// Closing the menu by clicking elsewhere in the row, once it is shown (it
	// listens for outside clicks some milliseconds after it appears).
	await menuButton.click();
	await expect(openConversation).toBeVisible();
	await animationsFinished(page.getByRole("menu"));
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await expect(openConversation).toBeHidden();
	await expect(page).toHaveURL(listURL);
	await expect(generationTable(page)).toBeVisible();

	// Dragging over the output's text.
	await page.mouse.move(box.x + 4, box.y + box.height / 2);
	await page.mouse.down();
	// The table can be wider than the viewport.
	const right = Math.min(box.x + box.width, page.viewportSize()?.width ?? 0);
	await page.mouse.move(right - 8, box.y + box.height / 2, { steps: 5 });
	await page.mouse.up();
	expect(
		await page.evaluate(() => window.getSelection()?.toString() ?? ""),
	).not.toBe("");
	await expect(page).toHaveURL(listURL);
	await expect(generationTable(page)).toBeVisible();

	await menuButton.click();
	await openConversation.click();
	await expect(page).toHaveURL(new RegExp(`/c/${conversation.id}(\\?|$)`));
	await expect(assistantMessages(page)).toContainText("A reply long enough");

	// A plain click on the row opens the generation.
	await page.goBack();
	await expect(page).toHaveURL(listURL);
	await page.evaluate(() => window.getSelection()?.removeAllRanges());
	await generationRows(page).first().getByRole("cell").nth(1).click();
	await expect(page).toHaveURL(`/generations/${generationId}`);
});

// Like the preset menu of the composer (generation-settings.spec.ts).
test("closes a row's menus with the first click outside each time", async ({
	page,
	api,
	llm,
}) => {
	await openAnswered(page, api, llm, { title: "Logs" });
	await page.goto("/generations?purpose=reply");
	const heading = await page
		.getByRole("heading", { name: "Generations", level: 1 })
		.boundingBox();
	if (heading === null) throw new Error("No heading box");
	const menu = page.getByRole("menu");
	for (const name of ["Logs", MODEL]) {
		const button = generationRows(page).first().getByRole("button", { name });
		for (let i = 0; i < 3; i++) {
			await button.click();
			await expect(menu).toBeVisible();
			await animationsFinished(menu);
			await page.mouse.click(heading.x + 5, heading.y + 5);
			await expect(menu).toBeHidden();
		}
	}
	await expect(page).toHaveURL(/\/generations\?purpose=reply$/);
});

// An untitled conversation (so that the list also has a title generation)
// with `count` questions and replies in a row.
async function seedReplies(api: ApiClient, llm: FakeLlm, count: number) {
	const conversation = await createConversation(api);
	let parentId: string | null = null;
	for (let i = 0; i < count; i++) {
		llm.reply(`Answer ${i}`);
		const posted = await sendMessage(
			api,
			conversation.id,
			parentId,
			`Question ${i}`,
		);
		const saved = await waitForConversation(api, conversation.id);
		const userId = posted.messages.find((m) => m.role === "user")?.id;
		parentId =
			saved.messages.find(
				(m) => m.role === "assistant" && m.parentId === userId,
			)?.id ?? null;
	}
	return conversation;
}

const LIST_SCROLL_TOP = 400;

// Filters the list to replies and scrolls it.
async function openScrolledList(page: Page): Promise<Locator> {
	await page.goto("/generations");
	await expect(generationRows(page)).toHaveCount(31);
	await page.getByLabel("Purpose", { exact: true }).click();
	await page.getByRole("option", { name: "Reply", exact: true }).click();
	await expect(page).toHaveURL(/\/generations\?purpose=reply$/);
	await expect(generationRows(page)).toHaveCount(30);

	const main = page.locator("main");
	await expect
		.poll(() => main.evaluate((e) => e.scrollHeight - e.clientHeight))
		.toBeGreaterThan(LIST_SCROLL_TOP);
	await main.evaluate((e, top) => {
		e.scrollTop = top;
	}, LIST_SCROLL_TOP);
	return main;
}

// Opens a row of the scrolled list and goes back with the details page's
// link, or with the browser's back button.
async function openAndComeBack(
	page: Page,
	{ back = "link" }: { back?: "link" | "browser" } = {},
) {
	const main = await openScrolledList(page);
	const row = generationRows(page).filter({ hasText: "Answer 10" });
	await expect(row).toBeInViewport();
	await row.getByRole("cell").last().click();
	await expect(page).toHaveURL(/\/generations\/[^/?]+$/);
	await expect(
		page.getByRole("heading", { name: "Generation", level: 1 }),
	).toBeVisible();
	await expect.poll(() => main.evaluate((e) => e.scrollTop)).toBe(0);

	if (back === "link") {
		await main.getByRole("link", { name: "Generations" }).click();
	} else {
		await page.goBack();
	}
	await expect(page).toHaveURL(/\/generations\?purpose=reply$/);
	await expect(generationRows(page)).toHaveCount(30);
	return main;
}

test("keeps the list's filters when coming back from a generation", async ({
	page,
	api,
	llm,
}) => {
	await seedReplies(api, llm, 30);
	await openAndComeBack(page);
	await expect(page.getByLabel("Purpose", { exact: true })).toHaveText("Reply");
	await expect(
		generationRows(page).filter({ hasText: "Answer 10" }),
	).toHaveCount(1);
});

test("keeps the list's scroll position when coming back from a generation", async ({
	page,
	api,
	llm,
}) => {
	await seedReplies(api, llm, 30);
	const main = await openAndComeBack(page);
	await expect
		.poll(() => main.evaluate((e) => e.scrollTop))
		.toBe(LIST_SCROLL_TOP);
	await expect(
		generationRows(page).filter({ hasText: "Answer 10" }),
	).toBeInViewport();

	// Again with the browser after going forward to the generation.
	await page.goForward();
	await expect(page).toHaveURL(/\/generations\/[^/?]+$/);
	await expect(
		page.getByRole("heading", { name: "Generation", level: 1 }),
	).toBeVisible();
	await page.goBack();
	await expect(generationRows(page)).toHaveCount(30);
	await expect
		.poll(() => main.evaluate((e) => e.scrollTop))
		.toBe(LIST_SCROLL_TOP);
});

test("keeps the list's scroll position when going back in the browser", async ({
	page,
	api,
	llm,
}) => {
	await seedReplies(api, llm, 30);
	const main = await openAndComeBack(page, { back: "browser" });
	await expect
		.poll(() => main.evaluate((e) => e.scrollTop))
		.toBe(LIST_SCROLL_TOP);
});

test("starts a new visit to the list at the top", async ({
	page,
	api,
	llm,
}) => {
	await seedReplies(api, llm, 30);
	const main = await openScrolledList(page);

	// A new visit to the list, though it is as long as the scrolled one.
	await page
		.getByRole("navigation", { name: "Pages" })
		.getByRole("link", { name: "Generations" })
		.click();
	await expect(page).toHaveURL(/\/generations$/);
	await expect(generationRows(page)).toHaveCount(31);
	await expect.poll(() => main.evaluate((e) => e.scrollTop)).toBe(0);

	// Coming back to the filtered list restores its place.
	await page.goBack();
	await expect(page).toHaveURL(/\/generations\?purpose=reply$/);
	await expect
		.poll(() => main.evaluate((e) => e.scrollTop))
		.toBe(LIST_SCROLL_TOP);
});

test("keeps the list's scroll position and pages after loading more", async ({
	page,
	api,
}) => {
	// More than a page of 50.
	for (let i = 0; i < 6; i++) {
		await Promise.all(
			Array.from({ length: 10 }, async (_, j) => {
				const conversation = await createConversation(api, {
					title: `Log ${i * 10 + j}`,
				});
				await sendMessage(api, conversation.id, null, "Question");
				await waitForConversation(api, conversation.id);
			}),
		);
	}
	await page.goto("/generations");
	const rows = generationRows(page);
	const main = page.locator("main");
	const more = main.getByRole("button", { name: "Load more" });
	await expect(rows).toHaveCount(50);
	await more.click();
	await expect(rows).toHaveCount(60);
	await expect(more).toHaveCount(0);

	// A row of the second page.
	await rows.nth(55).evaluate((e) => e.scrollIntoView({ block: "center" }));
	const top = await main.evaluate((e) => e.scrollTop);
	expect(top).toBeGreaterThan(0);

	for (const back of ["link", "browser"]) {
		await rows.nth(55).getByRole("link").click();
		await expect(page).toHaveURL(/\/generations\/[^/?]+$/);
		await expect(
			page.getByRole("heading", { name: "Generation", level: 1 }),
		).toBeVisible();
		await expect.poll(() => main.evaluate((e) => e.scrollTop)).toBe(0);
		if (back === "link") {
			await main.getByRole("link", { name: "Generations" }).click();
		} else {
			await page.goBack();
		}
		await expect(rows).toHaveCount(60);
		await expect.poll(() => main.evaluate((e) => e.scrollTop)).toBe(top);
		await expect(rows.nth(55)).toBeInViewport();
	}
});

test.describe("the panel of a conversation's generations", () => {
	const LONG_MODEL =
		"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";

	test("opens over the conversation and leaves it in place", async ({
		page,
		api,
		llm,
	}) => {
		const { id } = await seedReplies(api, llm, 30);
		await page.goto(`/c/${id}`);
		const thread = mainThread(page);
		await expect(thread.getByText("Answer 29")).toBeInViewport();
		await thread.evaluate((e) => {
			e.scrollTop = 500;
		});
		const place = () =>
			page.evaluate(() => [window.location.href, window.history.length]);
		const before = await place();

		const panel = await openGenerationsPanel(page);
		// The replies and the title.
		const rows = panel.locator("tbody").getByRole("row");
		await expect(rows).toHaveCount(31);
		await animationsFinished(panel);
		await expect(
			panel.getByRole("columnheader").filter({ visible: true }),
		).toHaveText(["Started", "Status", "Model", "Duration"]);

		// The list keeps its place while a generation is shown instead of it.
		const row = rows.nth(25);
		await row.evaluate((e) => e.scrollIntoView({ block: "center" }));
		const top = (await row.boundingBox())?.y;
		await row.getByRole("cell").nth(1).click();
		const details = page.getByRole("dialog", { name: "Generation details" });
		await expect(field(details, "Status")).toHaveText("Complete");
		await expect(page.getByRole("dialog")).toHaveCount(1);
		const back = details.getByRole("button", { name: "Back to the list" });
		await expect(back).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(rows).toHaveCount(31);
		await expect(row.getByRole("link")).toBeFocused();
		expect((await row.boundingBox())?.y).toBe(top);

		// The link opens it as well.
		await page.keyboard.press("Enter");
		await expect(field(details, "Status")).toHaveText("Complete");
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(
			thread.getByRole("button", { name: "Generations" }),
		).toBeFocused();
		expect(await place()).toEqual(before);
		expect(await thread.evaluate((e) => e.scrollTop)).toBe(500);
	});

	test("does not stick out of a narrow screen", async ({ page, api, llm }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		const { id } = await createConversation(api, { title: "Narrow" });
		llm.reply("The ferries leave at seven in the morning. ".repeat(6));
		await sendMessage(api, id, null, "Question", { model: LONG_MODEL });
		await waitForConversation(api, id);
		await page.goto(`/c/${id}`);
		const panel = await openGenerationsPanel(page);
		const table = panel.getByRole("table", { name: "Generations" });
		await expect(table).toBeVisible();
		await animationsFinished(panel);

		// By how much anything in the panel is wider than its container, which
		// would scroll.
		const overflow = (scope: Locator) =>
			scope.evaluate((element) =>
				Math.max(
					...[element, ...element.querySelectorAll("*")]
						.filter((e) =>
							["auto", "scroll"].includes(getComputedStyle(e).overflowX),
						)
						.map((e) => e.scrollWidth - e.clientWidth),
				),
			);
		const box = await panel.boundingBox();
		expect([box?.x, box?.width]).toEqual([0, 390]);
		expect(await overflow(panel)).toBeLessThanOrEqual(0);

		// Room for the model, whose long name is cut off.
		await page.setViewportSize({ width: 1280, height: 844 });
		const model = panel.getByText(LONG_MODEL, { exact: true });
		await expect(model).toBeVisible();
		expect(await overflow(panel)).toBeLessThanOrEqual(0);
		expect(
			await model.evaluate((e) => e.scrollWidth - e.clientWidth),
		).toBeGreaterThan(0);
	});

	test("opens the filtered list in a page", async ({ page, api, llm }) => {
		await openAnswered(page, api, llm, { title: "Other" });
		const { conversation } = await openAnswered(page, api, llm, {
			title: "Logs",
		});
		const panel = await openGenerationsPanel(page);
		await expect(panel.locator("tbody").getByRole("row")).toHaveCount(1);
		await panel.getByRole("link", { name: "Open in page" }).click();
		await expect(page).toHaveURL(
			`/generations?conversationId=${conversation.id}`,
		);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(
			page.getByRole("list", { name: "Filters" }).getByRole("listitem"),
		).toHaveText(["Conversation:Logs"]);
		await expect(generationRows(page)).toHaveCount(1);
	});
});
