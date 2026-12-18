import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig } from "../src/server.ts";
import { assistantMessages } from "../src/ui.ts";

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
