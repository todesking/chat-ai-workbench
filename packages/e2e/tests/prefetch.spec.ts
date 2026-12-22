import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig } from "../src/server.ts";
import { assistantMessages, openGenerationDetails } from "../src/ui.ts";

useServerConfig((llmURL) => {
	const config = e2eConfig(llmURL);
	return {
		...config,
		presets: config.presets.map((preset) => ({
			...preset,
			settings: { ...preset.settings, prefetchUrls: { onError: "fail" } },
		})),
	};
});

const PAGE_PATH = "/notes";
const PAGE_MARKER = "Prefetched page body marker";
const PAGE_HTML = `<!doctype html>
<html><head><title>Notes</title></head>
<body><article><h1>Notes</h1>
<p>${PAGE_MARKER}. The page is long enough for the extraction to keep it, with a few sentences about testing the whole application through its user interface.</p>
<p>A second paragraph keeps the article above the minimum length that the extraction wants before it accepts a page as an article.</p>
</article></body></html>`;

test("fetches the URL of the message before the model is called", async ({
	page,
	api,
	llm,
	site,
}) => {
	site.page(PAGE_PATH, PAGE_HTML, "text/html");
	const conversation = await createConversation(api, { title: "Prefetch" });
	llm.reply("A summary of the page.");
	await sendMessage(
		api,
		conversation.id,
		null,
		`Summarize ${site.url(PAGE_PATH)}`,
	);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText("A summary of the page.")).toBeVisible();

	await reply.getByRole("button", { name: /^web_fetch( · |$)/ }).click();
	await expect(reply.getByText("Auto-fetched")).toBeVisible();

	const first = llm.requestsOf("reply")[0];
	expect(JSON.stringify(first?.body)).toContain(PAGE_MARKER);

	// The prefetch is the first step, before the one LLM call.
	const details = await openGenerationDetails(page, reply);
	const rows = details.getByRole("table", { name: "Steps" }).getByRole("row");
	await expect(rows).toHaveCount(3);
	await expect(rows.nth(1)).toContainText("URL prefetch");
	await expect(
		rows.nth(1).getByRole("list", { name: "Tools of step 1" }),
	).toContainText("web_fetch");
	await expect(rows.nth(2)).toContainText("stop");

	// The row opens the prefetch's step, which has no input nor raw data.
	await rows.nth(1).click();
	const picker = details.getByRole("combobox", { name: "Step" });
	await expect(picker).toHaveText("Step 1 · URL prefetch");
	await expect(details.getByText(/^No input: the app fetched/)).toBeVisible();
	await expect(
		details
			.getByRole("list", { name: "Output" })
			.getByRole("button", { name: /^web_fetch / }),
	).toContainText("Auto-fetched");
	await details.getByRole("tab", { name: "Raw data" }).click();
	await expect(
		details.getByText(/^The URL prefetch made no LLM call/),
	).toBeVisible();

	await picker.click();
	await page.getByRole("option", { name: "Step 2 · stop" }).click();
	await expect(
		details.getByRole("region", { name: "Request body" }),
	).toContainText(PAGE_MARKER);
});

test("ends the reply with an error when the URL cannot be fetched", async ({
	page,
	api,
	llm,
	site,
}) => {
	const conversation = await createConversation(api, { title: "Prefetch" });
	const url = site.url("/missing");
	await sendMessage(api, conversation.id, null, `Summarize ${url}`);
	await waitForConversation(api, conversation.id, (c) =>
		c.messages.some((m) => m.role === "assistant"),
	);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText(/Failed to fetch/)).toBeVisible();
	await expect(
		reply.getByRole("list", { name: "Failed URLs" }).getByText(url),
	).toBeVisible();
	expect(llm.requestsOf("reply")).toHaveLength(0);
});
