import { openDatabase } from "@caw/core";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	getConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import {
	expect,
	restartTest as test,
	useServerConfig,
} from "../src/fixtures.ts";
import { e2eConfig } from "../src/server.ts";
import { assistantMessages, openGenerationDetails } from "../src/ui.ts";

useServerConfig((llmURL) => {
	const config = e2eConfig(llmURL);
	return {
		...config,
		presets: config.presets.map((preset) => ({
			...preset,
			settings: { ...preset.settings, tools: { web_fetch: {} } },
		})),
	};
});

const PAGE_PATH = "/notes.txt";

function generationOf(api: ApiClient, id: string) {
	return parseResponse(api.api.generations[":id"].$get({ param: { id } }));
}

function rawOf(api: ApiClient, id: string, call: number) {
	return parseResponse(
		api.api.generations[":id"].calls[":call"].raw.$get({
			param: { id, call: String(call) },
		}),
	);
}

type Raw = Awaited<ReturnType<typeof rawOf>>;

function chunksOf(raw: Raw): string[] {
	return raw.attempts.flatMap((attempt) =>
		attempt.responseChunks.map((chunk) => chunk.data),
	);
}

// The text the response chunks brought.
function textOf(raw: Raw): string {
	return chunksOf(raw)
		.flatMap((data) => [...data.matchAll(/"content":"([^"]*)"/g)])
		.map((match) => match[1])
		.join("");
}

// The records of an interrupted generation belong together: every LLM call has
// its request and attempts in the raw data, no other call has raw data, and the
// message has just the text of the saved response chunks.
async function expectConsistentRecords(
	api: ApiClient,
	conversationId: string,
	generationId: string,
) {
	const generation = await generationOf(api, generationId);
	expect(generation.status).toBe("error");
	expect(generation.error?.code).toBe("interrupted");
	const { llmCalls, toolRuns } = generation;
	expect(llmCalls.map((call) => call.call)).toEqual(llmCalls.map((_, i) => i));
	const raws: Raw[] = [];
	for (const { call, attempts } of llmCalls) {
		const raw = await rawOf(api, generationId, call);
		expect(raw.requestBody).not.toBeNull();
		expect(attempts).toHaveLength(1);
		expect(raw.attempts.map((attempt) => attempt.startedAt)).toEqual(
			attempts.map((attempt) => attempt.startedAt),
		);
		expect(chunksOf(raw).length).toBeGreaterThan(0);
		raws.push(raw);
	}
	const beyond = await api.api.generations[":id"].calls[":call"].raw.$get({
		param: { id: generationId, call: String(llmCalls.length) },
	});
	expect(beyond.status).toBe(404);

	const { messages } = await getConversation(api, conversationId);
	const content =
		messages.find((m) => m.id === generation.messageId)?.content ?? [];
	expect(
		content.map((part) => (part.type === "text" ? part.text : "")).join(""),
	).toBe(raws.map(textOf).join(""));
	for (const run of toolRuns) {
		expect(content[run.callPart]?.type).toBe("tool-call");
		expect(run.finishedAt === null).toBe(run.resultPart === null);
		if (run.resultPart !== null) {
			expect(content[run.resultPart]?.type).toBe("tool-result");
		}
	}
	return { generation, raws, content };
}

// The page's own errors, for tests of what is shown for unusual data.
function pageErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	return errors;
}

function rowsOf(details: Locator, table: string): Locator {
	return details
		.getByRole("table", { name: table })
		.locator("tbody")
		.getByRole("row");
}

test("keeps the records of a long generation together when the server crashes", async ({
	page,
	api,
	llm,
	site,
	childServer,
}) => {
	site.page(PAGE_PATH, "Page text", "text/plain");
	const conversation = await createConversation(api, { title: "Crash" });
	llm.replyToolCalls([
		{ name: "web_fetch", arguments: { url: site.url(PAGE_PATH) } },
	]);
	const stream = llm.replyStream();
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const generationId = posted.generation?.id;
	if (generationId === undefined) throw new Error("No generation");
	await stream.request;

	// Chunks keep coming, so that the crash falls between two saves.
	let sent = 0;
	const pump = setInterval(() => void stream.send(`word${++sent} `), 10);
	try {
		await expect
			.poll(async () => {
				const { llmCalls } = await generationOf(api, generationId);
				return llmCalls.length < 2
					? ""
					: textOf(await rawOf(api, generationId, 1));
			})
			.toContain("word100 ");
		await childServer.stop("SIGKILL");
	} finally {
		clearInterval(pump);
	}
	await childServer.start();

	const { generation, raws } = await expectConsistentRecords(
		api,
		conversation.id,
		generationId,
	);
	expect(generation.llmCalls.map((call) => call.finishReason)).toEqual([
		"tool-calls",
		null,
	]);
	expect(generation.toolRuns).toMatchObject([
		{ call: 0, toolName: "web_fetch", isError: false },
	]);
	const [, second] = raws;
	if (second === undefined) throw new Error("No second call");
	const chunkCount = chunksOf(second).length;

	await page.goto(`/c/${conversation.id}`);
	const details = await openGenerationDetails(
		page,
		assistantMessages(page).first(),
	);
	const steps = rowsOf(details, "Steps");
	await expect(steps).toHaveCount(2);
	await expect(steps.first()).toContainText("web_fetch");
	await expect(rowsOf(details, "Attempts")).toHaveCount(2);
	await steps.last().click();
	await expect(
		details.getByText(/^No output was recorded for this generation\./),
	).toBeVisible();
	await details.getByRole("button", { name: "Open Raw data" }).click();
	await expect(
		details.getByRole("region", { name: "Request body" }),
	).toContainText("Page text");
	await expect(
		details.getByRole("heading", { name: `Response chunks (${chunkCount})` }),
	).toBeVisible();
	await expect(
		details.getByRole("list", { name: "Response chunks" }),
	).toContainText("word100 ");
});

test("keeps the records together when the server crashes during a tool run", async ({
	api,
	llm,
	site,
	childServer,
}) => {
	site.page(PAGE_PATH, "Page text", "text/plain");
	const release = site.hold(PAGE_PATH);
	const conversation = await createConversation(api, { title: "Crash" });
	const stream = llm.replyStream();
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const generationId = posted.generation?.id;
	if (generationId === undefined) throw new Error("No generation");
	await stream.send("Fetching the page.");
	await stream.toolCall({
		name: "web_fetch",
		arguments: { url: site.url(PAGE_PATH) },
	});
	await stream.finish("tool_calls");
	await expect
		.poll(async () => (await generationOf(api, generationId)).toolRuns.length)
		.toBe(1);
	await childServer.stop("SIGKILL");
	release();
	await childServer.start();

	const { generation, content } = await expectConsistentRecords(
		api,
		conversation.id,
		generationId,
	);
	expect(generation.llmCalls).toMatchObject([
		{ finishReason: "tool-calls", outputStart: 0, outputEnd: 2 },
	]);
	expect(generation.toolRuns).toMatchObject([
		{ call: 0, callPart: 1, resultPart: null, finishedAt: null },
	]);
	expect(content.map((part) => part.type)).toEqual(["text", "tool-call"]);
});

test("shows the details of generations older than the records of their steps", async ({
	page,
	api,
	llm,
	site,
	childServer,
}) => {
	const errors = pageErrors(page);
	site.page(PAGE_PATH, "Page text", "text/plain");
	const conversation = await createConversation(api);
	llm.replyToolCalls([
		{ name: "web_fetch", arguments: { url: site.url(PAGE_PATH) } },
	]);
	llm.reply("Old answer");
	llm.title("Old title");
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id, (c) => c.title !== null);
	await childServer.stop("SIGTERM");

	// As the migration that changed the records left the generations before it:
	// without LLM calls, tool runs and raw data, and the title generations made
	// before the output was recorded also without it.
	const { db, close } = openDatabase({ dataDir: childServer.dataDir });
	db.$client.exec(`
		DELETE FROM generation_tool_runs;
		DELETE FROM generation_llm_calls;
		UPDATE generations SET output = NULL WHERE purpose = 'title';
	`);
	for (const table of [
		"generation_requests",
		"generation_attempts",
		"generation_response_chunks",
	]) {
		expect(
			db.$client.prepare(`SELECT count(*) FROM ${table}`).pluck().get(),
		).toBe(0);
	}
	close();
	await childServer.start();

	await page.goto("/generations");
	const rows = page
		.getByRole("table", { name: "Generations" })
		.locator("tbody")
		.getByRole("row");
	await expect(rows).toHaveCount(2);
	const main = page.locator("main");
	for (const purpose of ["reply", "title"]) {
		const row = rows.filter({
			has: page.getByRole("cell", { name: purpose, exact: true }),
		});
		// Status, tokens and output.
		await expect(row.getByRole("cell").nth(1)).toHaveText("complete");
		await expect(row.getByRole("cell").nth(5)).toHaveText("");
		await expect(row.getByRole("cell").last()).toHaveText(
			purpose === "reply" ? "Old answer" : "",
		);
		await row.getByRole("link").click();

		await expect(
			main.getByRole("region", { name: "Usage" }).getByText("Not reported."),
		).toBeVisible();
		for (const table of ["Steps", "Attempts"]) {
			await expect(main.getByRole("table", { name: table })).toHaveCount(0);
		}
		await expect(
			main.getByRole("region", { name: "Settings", exact: true }),
		).toContainText(purpose === "reply" ? "web_fetch" : "maxOutputTokens");
		await main.getByRole("tab", { name: "Steps" }).click();
		await expect(
			main.getByText("The generation ended before calling the LLM."),
		).toBeVisible();
		await expect(main.getByRole("tab", { name: "Raw data" })).toHaveCount(0);
		expect(await main.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
			false,
		);
		await main.getByRole("link", { name: "Generations" }).click();
		await expect(rows).toHaveCount(2);
	}

	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText("Old answer")).toBeVisible();
	const details = await openGenerationDetails(page, reply);
	await expect(
		details.getByRole("region", { name: "Usage" }).getByText("Not reported."),
	).toBeVisible();
	expect(errors).toEqual([]);
});
