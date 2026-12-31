import { readFileSync } from "node:fs";
import { ConfigSchema } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	type getConversation,
	postedMessage,
	regenerate,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, restartTest, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig } from "../src/server.ts";
import type { TestSite } from "../src/test-site.ts";
import { SITE_HOST } from "../src/tool-fetch.ts";
import {
	assistantMessages,
	chooseRegenerate,
	openGenerationDetails,
} from "../src/ui.ts";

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

const ARTICLE_PATH = "/article";
const ARTICLE_TITLE = "Notes on testing";
const ARTICLE_SENTENCE =
	"End-to-end tests drive the whole application through its user interface";
const SCRIPT_MARKER = "The script did not run";
const IMAGE_ALT = "A diagram of the test setup";

// An article (long enough for the extraction) with an image and a script
// that rewrites the marker paragraph.
const ARTICLE_HTML = `<!doctype html>
<html>
<head><title>${ARTICLE_TITLE}</title></head>
<body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article>
<h1>${ARTICLE_TITLE}</h1>
<p>${ARTICLE_SENTENCE}, the way its users do. They are slower than unit tests, so they cover the paths that only show up when every part runs together.</p>
<p>A fake language model answers the requests of the server, and a small web site in the test process serves the pages that the tools fetch, so nothing reaches the network.</p>
<p><img src="/diagram.png" alt="${IMAGE_ALT}"></p>
<p id="marker">${SCRIPT_MARKER}</p>
<script>document.getElementById("marker").textContent = "The script ran";</script>
</article>
</body>
</html>`;

function fetchArticleCall(site: TestSite) {
	return { name: "web_fetch", arguments: { url: site.url(ARTICLE_PATH) } };
}

// Queues a reply that fetches the article, then answers `summary`.
function replyFetchingArticle(llm: FakeLlm, site: TestSite, summary: string) {
	llm.replyToolCalls([fetchArticleCall(site)]);
	llm.reply(summary);
}

// The collapsed group of a reply's reasoning and tool calls.
function activityGroup(reply: Locator): Locator {
	return reply.getByRole("button", { name: /^(Reasoning|web_fetch)( · |$)/ });
}

function toolCall(reply: Locator): Locator {
	return reply.getByRole("button", { name: /^web_fetch / });
}

// Opens the activity group and the tool call of a finished reply.
async function expandToolCall(reply: Locator): Promise<Locator> {
	await activityGroup(reply).click();
	await toolCall(reply).click();
	await expect(toolCall(reply)).toHaveAttribute("aria-expanded", "true");
	return reply;
}

type Conversation = Awaited<ReturnType<typeof getConversation>>;

// The output of the web_fetch result in the newest reply.
function newestToolOutput(conversation: Conversation) {
	const replies = conversation.messages.filter((m) => m.role === "assistant");
	const result = replies
		.at(-1)
		?.content.find((part) => part.type === "tool-result");
	if (result?.type !== "tool-result") throw new Error("No tool result");
	return result.output;
}

// A titled conversation whose question got a reply that fetched the
// article, open on the page.
async function openFetchedReply(
	page: Page,
	api: ApiClient,
	llm: FakeLlm,
	site: TestSite,
) {
	site.page(ARTICLE_PATH, ARTICLE_HTML);
	const conversation = await createConversation(api, { title: "Tools" });
	replyFetchingArticle(llm, site, "A summary of the article.");
	const posted = await sendMessage(api, conversation.id, null, "Summarize");
	const saved = await waitForConversation(
		api,
		conversation.id,
		(c) => c.messages.length === 2,
	);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText("A summary of the article.")).toBeVisible();
	return { conversation, posted, saved, reply };
}

test("shows the tool call running, then done, grouped with the reasoning", async ({
	page,
	api,
	llm,
	site,
}) => {
	site.page(ARTICLE_PATH, ARTICLE_HTML);
	const release = site.hold(ARTICLE_PATH);
	const conversation = await createConversation(api, { title: "Tools" });
	const fetching = llm.replyStream();
	const answering = llm.replyStream();
	await sendMessage(api, conversation.id, null, "Summarize");
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();

	await fetching.reasoning("Fetching the page first.");
	await expect(reply.getByText("Fetching the page first.")).toBeVisible();
	await expect(activityGroup(reply)).toHaveAttribute("aria-expanded", "true");
	await fetching.toolCall(fetchArticleCall(site));
	await fetching.finish("tool_calls");

	await expect(toolCall(reply)).toContainText("Running");
	await expect(activityGroup(reply)).toHaveText(
		/^Reasoning · web_fetchRunning$/,
	);
	await expect.poll(() => site.requestsTo(ARTICLE_PATH)).toBe(1);
	await expect(toolCall(reply)).toContainText("Running");

	release();
	await expect(toolCall(reply)).toContainText(ARTICLE_TITLE);
	await expect(toolCall(reply)).toContainText("Done");
	await expect(activityGroup(reply)).toHaveText("Reasoning · web_fetch");
	// Still open while the reply is being written.
	await answering.request;
	await answering.send("The article is about testing.");
	await expect(reply.getByText("The article is about testing.")).toBeVisible();
	await expect(activityGroup(reply)).toHaveAttribute("aria-expanded", "true");
	await expect(reply.getByText("Fetching the page first.")).toBeVisible();

	await answering.finish();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expect(activityGroup(reply)).toHaveAttribute("aria-expanded", "false");
	await expect(reply.getByText("Fetching the page first.")).toBeHidden();
	await expect(toolCall(reply)).toBeHidden();
});

test("records the tool result in the raw request of the second LLM call", async ({
	page,
	api,
	llm,
	site,
}) => {
	const { reply } = await openFetchedReply(page, api, llm, site);
	const details = await openGenerationDetails(page, reply);
	// Steps opens on the last step, the second LLM call, whose input folds
	// what it shares with the first call's.
	await details.getByRole("tab", { name: "Steps" }).click();
	await expect(details.getByRole("combobox", { name: "Step" })).toHaveText(
		"Step 2 · stop",
	);
	const input = details.getByRole("list", { name: "Input" });
	await expect(
		input.getByRole("button", { name: /^Same as step 1 \(/ }),
	).toBeVisible();
	await expect(
		input.getByRole("button", { name: /^web_fetch / }),
	).toBeVisible();
	await details.getByRole("tab", { name: "Raw data" }).click();

	const body = details.getByRole("region", { name: "Request body" });
	await expect(body).toContainText('"role": "tool"');
	await expect(body).toContainText(ARTICLE_SENTENCE);
	await expect(body).toContainText(site.url(ARTICLE_PATH));
});

test("does not run the scripts of a raw response opened from the tool call", async ({
	page,
	api,
	llm,
	site,
}) => {
	const { reply } = await openFetchedReply(page, api, llm, site);
	await expandToolCall(reply);
	const link = reply.getByRole("link", { name: /^Open the raw response/ });
	await expect(link).toHaveAttribute("target", "_blank");
	const href = await link.getAttribute("href");
	expect(href).toMatch(/^\/api\/blobs\/[0-9a-f]{64}$/);

	// The page runs its script when opened from the site itself.
	await page.goto(site.directUrl(ARTICLE_PATH));
	await expect(page.locator("#marker")).toHaveText("The script ran");

	// A second tab cannot be opened here (see playwright.config.ts), so the
	// raw response is opened in this one.
	const response = await page.goto(href ?? "");
	expect(response?.headers()["content-security-policy"]).toBe("sandbox");
	await expect(page.locator("#marker")).toHaveText(SCRIPT_MARKER);
	await expect(
		page.getByRole("heading", { name: ARTICLE_TITLE }),
	).toBeVisible();
});

test("shows the images of a Markdown body as links that open a new tab", async ({
	page,
	api,
	llm,
	site,
}) => {
	const { reply } = await openFetchedReply(page, api, llm, site);
	await expandToolCall(reply);
	const body = reply.getByRole("region", { name: "Body" });
	// Rendered once the body is loaded.
	await expect(body.getByRole("paragraph").first()).toHaveText(
		`Citation Marker: ${SITE_HOST}`,
	);
	await expect(body.getByText(ARTICLE_SENTENCE)).toBeVisible();

	const image = body.getByRole("link", { name: IMAGE_ALT });
	const imageURL = site.url("/diagram.png");
	await expect(image).toHaveAttribute("href", imageURL);
	await expect(image).toHaveAttribute("title", `Image: ${imageURL}`);
	await expect(image).toHaveAttribute("target", "_blank");
	await expect(image).toHaveAttribute("rel", "noopener noreferrer");
	await expect(body.locator("img")).toHaveCount(0);
	expect(site.requestsTo("/diagram.png")).toBe(0);
});

test("renders a Markdown body opened in the generation details once it is loaded", async ({
	page,
	api,
	llm,
	site,
}) => {
	const { reply } = await openFetchedReply(page, api, llm, site);
	const blobs = Promise.withResolvers<void>();
	await page.route("**/api/blobs/*", async (route) => {
		await blobs.promise;
		await route.continue();
	});
	const details = await openGenerationDetails(page, reply);
	await details.getByRole("button", { name: "Open step 1" }).click();
	await details
		.getByRole("list", { name: "Output" })
		.getByRole("button", { name: /^web_fetch / })
		.click();
	const loading = details.getByText("Loading…");
	const body = details.getByRole("region", { name: "Body" });
	await expect(loading).toBeVisible();
	await expect(body).toHaveCount(0);

	blobs.resolve();
	await expect(body.getByRole("paragraph").first()).toHaveText(
		`Citation Marker: ${SITE_HOST}`,
	);
	await expect(body.getByText(ARTICLE_SENTENCE)).toBeVisible();
	await expect(body.getByRole("link", { name: IMAGE_ALT })).toBeVisible();
	await expect(loading).toHaveCount(0);
});

test("saves the Kagi Extract fallback on the tools settings page", async ({
	page,
	server,
}) => {
	await page.goto("/settings/tools");
	const settings = page.getByRole("region", { name: "web_fetch" });
	const fallback = settings.getByLabel("kagiExtractFallback");
	await expect(fallback).toHaveText("Default (false)");
	await fallback.click();
	await page.getByRole("option", { name: "true", exact: true }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	const config = ConfigSchema.parse(
		JSON.parse(readFileSync(server.configPath, "utf8")),
	);
	expect(config.tools).toEqual({
		web_fetch: { options: { kagiExtractFallback: true } },
	});
	await page.reload();
	await expect(fallback).toHaveText("true");

	await settings.getByRole("button", { name: "Reset to defaults" }).click();
	await expect(fallback).toHaveText("Default (false)");
	await expect(settings.getByText("Unsaved changes")).toHaveCount(0);
	await page.reload();
	await expect(fallback).toHaveText("Default (false)");
});

test("scrolls the tools settings page only in its own area", async ({
	page,
}) => {
	await page.goto("/settings/tools");
	await expect(page.getByRole("region", { name: "web_fetch" })).toBeVisible();
	const overflows = (selector: string) =>
		page
			.locator(selector)
			.evaluate((element) => element.scrollHeight > element.clientHeight);
	expect(await overflows("main")).toBe(true);
	expect(await overflows("html")).toBe(false);
});

test("asks once before the unsaved options of tools are lost", async ({
	page,
}) => {
	const dialogs: string[] = [];
	page.on("dialog", async (dialog) => {
		dialogs.push(dialog.type());
		await dialog.dismiss();
	});
	const question = page.getByRole("dialog", {
		name: "Discard unsaved changes?",
	});
	const options = (tool: string, option: string) =>
		page.getByRole("region", { name: tool, exact: true }).getByLabel(option);
	await page.goto("/settings/general");
	await page.getByRole("link", { name: "Tools", exact: true }).click();
	const maxChars = options("web_fetch", "maxChars");
	await maxChars.fill("40");
	await options("kagi_search", "limit").fill("5");

	await page.evaluate(() => location.reload());
	await expect.poll(() => dialogs).toEqual(["beforeunload"]);

	await page.evaluate(() => history.back());
	await expect(question).toHaveCount(1);
	await expect(question).toContainText(
		/the options of \w+ and the options of \w+ have not been saved/,
	);
	await question.getByRole("button", { name: "Keep editing" }).click();
	await expect(question).toHaveCount(0);
	await expect(page).toHaveURL("/settings/tools");
	await expect(maxChars).toHaveValue("40");

	await page.evaluate(() => history.back());
	await question.getByRole("button", { name: "Discard changes" }).click();
	await expect(page).toHaveURL("/settings/general");
	await expect(question).toHaveCount(0);
	await page.evaluate(() => history.forward());
	await expect(maxChars).toHaveValue("");
	expect(dialogs).toEqual(["beforeunload"]);
});

test("fetches the page again when regenerating with cacheMaxAge 0", async ({
	page,
	api,
	llm,
	site,
}) => {
	const { reply } = await openFetchedReply(page, api, llm, site);
	const regenerateWith = async (cacheMaxAge: string, summary: string) => {
		await chooseRegenerate(page, reply, "Regenerate with changes…");
		const dialog = page.getByRole("dialog", {
			name: "Regenerate with changes",
		});
		await expect(dialog.getByLabel("web_fetch", { exact: true })).toBeChecked();
		await dialog.getByLabel("cacheMaxAge").fill(cacheMaxAge);
		replyFetchingArticle(llm, site, summary);
		await dialog.getByRole("button", { name: "Regenerate" }).click();
		await expect(reply.getByText(summary)).toBeVisible();
		await expect(reply).toHaveAttribute("aria-busy", "false");
		await expandToolCall(reply);
	};
	const cached = toolCall(reply).getByText("Cached");

	await regenerateWith("60", "Summary 2");
	await expect(cached).toBeVisible();
	expect(site.requestsTo(ARTICLE_PATH)).toBe(1);

	await regenerateWith("0", "Summary 3");
	await expect(cached).toHaveCount(0);
	expect(site.requestsTo(ARTICLE_PATH)).toBe(2);
});

test("tells how to set the API key when Kagi Search has none", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Tools" });
	llm.replyToolCalls([
		{ name: "kagi_search", arguments: { query: "e2e tests" } },
	]);
	llm.reply("The search failed.");
	await sendMessage(api, conversation.id, null, "Search", {
		tools: { kagi_search: {} },
	});
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(reply.getByText("The search failed.")).toBeVisible();
	await reply.getByRole("button", { name: /^kagi_search ?Error ×1$/ }).click();
	await reply
		.getByRole("button", { name: /^kagi_search .*e2e tests.*Error$/ })
		.click();
	const output = reply.getByRole("region", { name: "Output" });
	await expect(
		output.getByRole("row", { name: "code missing_api_key", exact: true }),
	).toBeVisible();
	await expect(output).toContainText(
		"Set tools.kagi_search.apiKey in config.json to",
	);
	// The model is told too.
	expect(JSON.stringify(llm.requestsOf("reply")[1]?.body)).toContain(
		"Set tools.kagi_search.apiKey in config.json to",
	);
});

test.describe("Kagi Search results", () => {
	useServerConfig((llmURL) => ({
		...e2eConfig(llmURL),
		tools: {
			kagi_search: { apiKey: { command: ["/bin/echo", "kagi-key"] } },
		},
	}));

	test("shows each field on its own line, with the markup in it as text", async ({
		page,
		api,
		llm,
		server,
	}) => {
		const results = [
			{
				url: "https://example.com/Foo_(bar)_*x*?a=1&copy=2!",
				title: "Fares [2026] & *discounts* of __init__ [a](b)",
				time: "2026-12-01T09:00:00Z",
				snippet:
					"- `code` 5~10 and 20~30, $$x$$ https://example.net/*/a_(b), **end** \\",
			},
			{
				url: "https://example.org/b",
				title: "*https://example.net/x_y A* and B*",
				snippet: "1. *one* <table> [^1]: ~~two~~ snake_case_name",
			},
			{
				url: "https://example.org/php",
				title: "php - What is the difference between <?php and <?=",
				snippet: "Use <?= $x ?> to echo a value.",
			},
			{
				url: "https://example.org/comment",
				title: "html - What does <!-- mean?",
				snippet: "<!-- starts a comment and --> ends it.",
			},
			{
				url: "https://example.org/doctype",
				title: "The <!DOCTYPE html declaration",
				snippet: 'Unlike <a href="',
			},
			{
				url: "https://example.org/vector",
				title: "std::vector<std::string> v",
				snippet: "<std::string> by Ann <me@example.com>",
			},
			...Array.from({ length: 3 }, (_, i) => ({
				url: `https://example.org/${i}`,
				title: `Result ${i}`,
				snippet: "# Not a heading",
			})),
			{
				url: "https://example.org/last",
				title: "Last",
				snippet: "2026. A year",
			},
		];
		server.toolAnswers.set("https://kagi.com/api/v1/search", {
			data: { search: results },
		});
		const conversation = await createConversation(api, { title: "Search" });
		llm.replyToolCalls([{ name: "kagi_search", arguments: { query: "q" } }]);
		llm.reply("Found.");
		await sendMessage(api, conversation.id, null, "Search", {
			tools: { kagi_search: {} },
		});
		await page.goto(`/c/${conversation.id}`);
		const reply = assistantMessages(page).first();
		await expect(reply.getByText("Found.")).toBeVisible();
		await reply.getByRole("button", { name: /^kagi_search/ }).click();
		await reply
			.getByRole("button", { name: /^kagi_search .*Search: q/ })
			.click();
		const body = reply.getByRole("region", { name: "Body" });
		const items = body.getByRole("listitem");
		await expect(items).toHaveCount(results.length);
		for (const [index, { url, title, snippet, ...rest }] of results.entries()) {
			const item = items.nth(index);
			const date = "time" in rest ? ["Date: 2026-12-01"] : [];
			const lines = [
				title,
				`Citation Marker: ${new URL(url).hostname}`,
				`URL: ${url}`,
				...date,
				snippet,
			];
			expect((await item.textContent())?.trim().split("\n")).toEqual(lines);
			await expect(item.locator("br")).toHaveCount(lines.length - 1);
			await expect(item.locator("strong")).toHaveText([title]);
			await expect(
				item.getByRole("link", { name: url, exact: true }),
			).toHaveJSProperty("href", new URL(url).href);
		}
		await expect(
			body.locator("em, del, code, h1, h2, table, blockquote, .katex"),
		).toHaveCount(0);
		await expect(
			items.first().getByRole("link", { name: "https://example.net/*/a_(b)" }),
		).toHaveAttribute("href", "https://example.net/*/a_(b)");
	});
});

test("runs the tools with the default options saved on the tools settings page", async ({
	page,
	api,
	llm,
	site,
	server,
}) => {
	await page.goto("/settings/tools");
	const settings = page.getByRole("region", { name: "web_fetch" });
	await expect(settings.getByLabel("maxChars")).toHaveValue("");
	await settings.getByLabel("maxChars").fill("40");
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	const config = ConfigSchema.parse(
		JSON.parse(readFileSync(server.configPath, "utf8")),
	);
	expect(config.tools).toEqual({ web_fetch: { options: { maxChars: 40 } } });

	site.page(ARTICLE_PATH, ARTICLE_HTML);
	const conversation = await createConversation(api, { title: "Tools" });
	replyFetchingArticle(llm, site, "A summary of the article.");
	await sendMessage(api, conversation.id, null, "Summarize");
	const saved = await waitForConversation(
		api,
		conversation.id,
		(c) => c.messages.length === 2,
	);
	expect(newestToolOutput(saved)).toMatchObject({ truncated: true });
	const generationId = saved.messages.at(-1)?.generation?.id;
	if (generationId === undefined) throw new Error("No generation");
	const generation = await parseResponse(
		api.api.generations[":id"].$get({ param: { id: generationId } }),
	);
	expect(generation.toolOptions).toMatchObject({ web_fetch: { maxChars: 40 } });

	await page.goto(`/generations/${generationId}`);
	const options = page
		.getByRole("region", { name: "Tool options" })
		.getByRole("region", { name: "web_fetch options" });
	await expect(options.getByText("maxChars")).toBeVisible();
	await expect(options.getByText("40", { exact: true })).toBeVisible();
});

restartTest(
	"reuses the cached page when regenerating, also after a restart",
	async ({ page, api, llm, site, childServer }) => {
		const { conversation, posted, saved, reply } = await openFetchedReply(
			page,
			api,
			llm,
			site,
		);
		const first = newestToolOutput(saved);
		expect(first).toMatchObject({ cached: false });
		expect(site.requestsTo(ARTICLE_PATH)).toBe(1);
		const fetchedAt =
			typeof first === "object" && first !== null && "fetchedAt" in first
				? first.fetchedAt
				: undefined;
		if (typeof fetchedAt !== "string") throw new Error("No fetch time");

		// Regenerates the reply and checks that the page was not fetched again.
		const expectCachedRegeneration = async (version: number) => {
			replyFetchingArticle(llm, site, `Summary ${version}`);
			await chooseRegenerate(page, reply);
			await expect(reply.getByText(`${version}/${version}`)).toBeVisible();
			await expect(reply.getByText(`Summary ${version}`)).toBeVisible();
			await expect(reply).toHaveAttribute("aria-busy", "false");
			expect(site.requestsTo(ARTICLE_PATH)).toBe(1);
			await expandToolCall(reply);
			await expect(toolCall(reply).getByText("Cached")).toHaveAttribute(
				"title",
				`Used a cached result from ${fetchedAt}`,
			);
			const output = reply.getByRole("region", { name: "Output" });
			for (const name of ["cached true", `fetchedAt ${fetchedAt}`]) {
				await expect(
					output.getByRole("row", { name, exact: true }),
				).toBeVisible();
			}
		};

		await expectCachedRegeneration(2);

		await childServer.stop("SIGTERM");
		await childServer.start();
		await page.reload();
		await expectCachedRegeneration(3);

		const userMessageId = postedMessage(posted, "user").id;
		replyFetchingArticle(llm, site, "Summary 4");
		await regenerate(api, conversation.id, userMessageId, {
			tools: { web_fetch: { cacheMaxAge: 0 } },
		});
		const refetched = await waitForConversation(
			api,
			conversation.id,
			(c) => c.messages.length === 5,
		);
		expect(site.requestsTo(ARTICLE_PATH)).toBe(2);
		expect(newestToolOutput(refetched)).toMatchObject({ cached: false });
		await page.reload();
		await expect(reply.getByText("4/4")).toBeVisible();
		await expandToolCall(reply);
		await expect(toolCall(reply)).toContainText("Done");
		await expect(toolCall(reply).getByText("Cached")).toHaveCount(0);
		await expect(
			reply
				.getByRole("region", { name: "Output" })
				.getByRole("row", { name: "cached false", exact: true }),
		).toBeVisible();
	},
);
