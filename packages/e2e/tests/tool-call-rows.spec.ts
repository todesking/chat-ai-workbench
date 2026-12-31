import { citeMarker } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	importConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	asidePane,
	assistantMessages,
	openGenerationDetails,
} from "../src/ui.ts";

const WIDE = { width: 1280, height: 900 };
const NARROW = { width: 390, height: 844 };
const NARROWEST = { width: 320, height: 700 };

const LONG_TITLE =
	"Timetable of the ferries between Dar es Salaam, Zanzibar and Pemba for the rainy season of 2026";
const LONG_URL = `https://ferries.example.com/timetables/${"season-2026-12-".repeat(8)}ferries.html`;
const LONG_QUERY =
	"timetable of the ferries between Dar es Salaam and Zanzibar in the rainy season";
const UNKNOWN_TOOL = "lookup_harbour_master_schedule_for_the_northern_coast";

type Call = {
	toolName: string;
	hosted?: true;
	input: Record<string, string | number>;
	output: Record<string, unknown>;
	isError?: boolean;
	origin?: "app";
};

const page_ = (title: string | undefined, url: string): Call => ({
	toolName: "web_fetch",
	input: { url },
	output: { ...(title === undefined ? {} : { title }), finalUrl: url },
});

const EVERY_MARK: Call = {
	toolName: "web_fetch",
	input: { url: LONG_URL },
	origin: "app",
	output: {
		title: LONG_TITLE,
		finalUrl: LONG_URL,
		cached: true,
		source: "kagi_extract",
		fallbackFrom: { error: "http_error", status: 403 },
		totalChars: 45_000,
		nextOffset: 20_000,
	},
};

const CALLS: readonly Call[] = [
	page_("Holidays", LONG_URL),
	page_(LONG_TITLE, "https://example.com/a"),
	page_(undefined, LONG_URL),
	EVERY_MARK,
	{ ...page_("Holidays", LONG_URL), isError: true },
	{
		toolName: "kagi_search",
		input: { query: "Pemba ferry" },
		output: { results: 4, nextOffset: 4, cached: true },
	},
	{
		toolName: "kagi_search",
		input: { query: LONG_QUERY },
		output: { results: 4, nextOffset: 4, cached: true },
	},
	{
		toolName: "search_project_documents",
		input: { query: "Pemba ferry" },
		output: { results: [{}, {}, {}] },
	},
	{
		toolName: "read_project_document",
		input: { documentId: "doc" },
		output: {
			name: "interview-transcripts-with-the-harbour-master-final-version.md",
			totalChars: 45_000,
			nextOffset: 20_000,
		},
	},
	{ toolName: UNKNOWN_TOOL, input: {}, output: {} },
];

const webSearch = (output: Record<string, unknown>): Call => ({
	toolName: "web_search",
	hosted: true,
	input: {},
	output,
});

const FOUND = [
	...Array.from({ length: 20 }, (_, i) => `${LONG_URL}?page=${i}`),
	"javascript:alert(1)",
];

// Of the search a provider runs.
const HOSTED_CALLS: readonly Call[] = [
	webSearch({
		action: { type: "search", queries: [LONG_QUERY, "Pemba ferry"] },
		sources: FOUND.map((url) => ({ type: "url", url })),
	}),
	webSearch({ action: { type: "openPage", url: LONG_URL } }),
	webSearch({
		action: { type: "findInPage", url: LONG_URL, pattern: LONG_QUERY },
	}),
	{ ...webSearch({ status: "failed" }), isError: true },
];

function toolContent(prefix: string, calls = CALLS) {
	return calls.flatMap((call, i) => {
		const toolCallId = `${prefix}-${i}`;
		const { toolName, input, output, origin, hosted } = call;
		const executed = hosted && { providerExecuted: hosted };
		return [
			{
				type: "tool-call" as const,
				toolCallId,
				toolName,
				input,
				...(origin === undefined ? {} : { origin }),
				...executed,
			},
			{
				type: "tool-result" as const,
				toolCallId,
				toolName,
				isError: call.isError ?? false,
				output: JSON.parse(JSON.stringify(output)),
				...executed,
			},
		];
	});
}

function rows(scope: Locator): Locator {
	return scope.locator("button:has(svg.lucide-wrench)");
}

// What sticks out of each row, and whether its status is inside it.
async function expectRowsWhole(scope: Locator, count: number) {
	await expect(rows(scope)).toHaveCount(count);
	const problems = await rows(scope).evaluateAll((buttons) =>
		buttons.flatMap((button) => {
			const box = button.getBoundingClientRect();
			const found: string[] = [];
			const name = button.textContent ?? "";
			if (button.scrollWidth > button.clientWidth) found.push(`row ${name}`);
			for (const element of button.querySelectorAll("*")) {
				const rect = element.getBoundingClientRect();
				if (rect.width === 0) continue;
				if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5) {
					found.push(`${element.textContent} out of ${name}`);
				}
				if (
					element instanceof HTMLElement &&
					!element.classList.contains("truncate") &&
					element.clientWidth > 0 &&
					element.scrollWidth > element.clientWidth
				) {
					found.push(`${element.textContent} overflows in ${name}`);
				}
			}
			const status = button.lastElementChild?.textContent;
			if (!/^(Done|Error|Running)$/.test(status ?? "")) {
				found.push(`no status in ${name}`);
			}
			return found;
		}),
	);
	expect(problems).toEqual([]);
}

async function isCut(text: Locator): Promise<boolean> {
	return text.evaluate((e) => e.scrollWidth > e.clientWidth);
}

// The boxes of two elements, read at the same moment. The second is waited for
// before the first is looked up, as the render that adds the second may move or
// replace the first.
async function boxesOf(first: Locator, second: Locator) {
	const other = await second.elementHandle();
	return first.evaluate((element, other) => {
		// Elements that are hidden or no longer on the page have no boxes.
		if (!element.getClientRects().length || !other?.getClientRects().length) {
			throw new Error("Not shown");
		}
		const box = (e: Element) => {
			const { x, y, width, height } = e.getBoundingClientRect();
			return { x, y, width, height };
		};
		return [box(element), box(other)] as const;
	}, other);
}

async function openActivity(reply: Locator) {
	await reply.getByRole("button", { expanded: false }).first().click();
}

async function importCalls(
	api: Parameters<typeof importConversation>[0],
	calls = CALLS,
) {
	return importConversation(api, {
		title: "Rows",
		activeLeafKey: "reply",
		messages: [
			{ key: "ask", role: "user", content: "When do the ferries leave?" },
			{
				key: "reply",
				role: "assistant",
				content: [
					...toolContent("main", calls),
					{ type: "text", text: "At seven in the morning." },
				],
			},
			{
				key: "aside",
				role: "user",
				content: "Which harbour?",
				aside: { quote: "seven" },
			},
			{
				key: "aside-reply",
				role: "assistant",
				content: [
					...toolContent("aside", calls),
					{ type: "text", text: "The northern one." },
				],
			},
		],
	});
}

async function expectMainRows(page: Page, reply: Locator) {
	await expectRowsWhole(reply, CALLS.length);
	const short = reply.getByText("Search: Pemba ferry", { exact: true });
	for (const text of await short.all()) expect(await isCut(text)).toBe(false);
	const holidays = reply.getByText("Holidays", { exact: true });
	for (const text of await holidays.all())
		expect(await isCut(text)).toBe(false);
	// The long URL is cut before the short title.
	expect(await isCut(rows(reply).first().getByText(LONG_URL))).toBe(true);
	expect(
		await page.evaluate(() => document.body.scrollWidth),
	).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
}

test("keeps the rows of tool calls readable and whole at any width", async ({
	page,
	api,
}) => {
	const { conversationId, messageIds } = await importCalls(api);
	for (const size of [WIDE, NARROW, NARROWEST]) {
		await page.setViewportSize(size);
		await page.goto(`/c/${conversationId}`);
		const reply = assistantMessages(page).first();
		await openActivity(reply);
		await expectMainRows(page, reply);

		// A wide row is one line, a narrow one has the URL under the title.
		const first = rows(reply).first();
		const [title, url] = await boxesOf(
			first.getByText("Holidays"),
			first.getByText(LONG_URL),
		);
		if (size === WIDE) expect(url.y).toBe(title.y);
		else expect(url.y).toBeGreaterThan(title.y);

		await page.goto(`/c/${conversationId}?aside=${messageIds["aside-reply"]}`);
		const aside = asidePane(page).getByRole("article", {
			name: "Assistant message",
		});
		await openActivity(aside);
		await expectRowsWhole(aside, CALLS.length);
	}
});

test("keeps the searches of a provider and the URLs they found whole at any width", async ({
	page,
	api,
}) => {
	const { conversationId, messageIds } = await importCalls(api, HOSTED_CALLS);
	for (const size of [WIDE, NARROW, NARROWEST]) {
		await page.setViewportSize(size);
		await page.goto(`/c/${conversationId}?aside=${messageIds["aside-reply"]}`);
		const aside = asidePane(page).getByRole("article", {
			name: "Assistant message",
		});
		await openActivity(aside);
		await expectRowsWhole(aside, HOSTED_CALLS.length);

		await page.goto(`/c/${conversationId}`);
		const reply = assistantMessages(page).first();
		await openActivity(reply);
		await expectRowsWhole(reply, HOSTED_CALLS.length);
		await expect(rows(reply).nth(0)).toContainText(`Search: ${LONG_QUERY}`);
		await expect(rows(reply).nth(0)).toContainText("21 results");
		await expect(rows(reply).nth(1)).toContainText(`Open: ${LONG_URL}`);

		await rows(reply).first().click();
		// The output below has lists too.
		const list = reply.getByRole("list").first();
		await expect(list.getByRole("listitem")).toHaveCount(FOUND.length);
		await expect(list.getByRole("link")).toHaveCount(FOUND.length - 1);
		// It scrolls inside, and only down.
		const { over, wider } = await list.evaluate((e) => ({
			over: e.scrollHeight > e.clientHeight,
			wider: e.scrollWidth > e.clientWidth,
		}));
		expect({ over, wider }).toEqual({ over: true, wider: false });
		expect(
			await page.evaluate(() => document.body.scrollWidth),
		).toBeLessThanOrEqual(size.width);
	}
});

const WIDE_OUTPUT: Call = {
	toolName: UNKNOWN_TOOL,
	input: {},
	output: {
		finalUrl: LONG_URL,
		unbroken: "x".repeat(400),
		harbours: [LONG_URL, "Pemba"],
		ferries: Array.from({ length: 3 }, (_, i) => ({
			...Object.fromEntries(
				Array.from({ length: 12 }, (_, n) => [`column_${n}`, `value ${n}`]),
			),
			url: `${LONG_URL}?ferry=${i}`,
			notes: LONG_QUERY,
		})),
		nested: { deeper: { deepest: { url: LONG_URL }, mixed: [1, [LONG_URL]] } },
		[`name_${"of_a_member_".repeat(10)}`]: "last",
	},
};

test("scrolls a wide output within itself at any width", async ({
	page,
	api,
}) => {
	const { conversationId, messageIds } = await importCalls(api, [WIDE_OUTPUT]);
	for (const size of [WIDE, NARROW, NARROWEST]) {
		await page.setViewportSize(size);
		for (const inAside of [false, true]) {
			const search = inAside ? `?aside=${messageIds["aside-reply"]}` : "";
			await page.goto(`/c/${conversationId}${search}`);
			const reply = inAside
				? asidePane(page).getByRole("article", { name: "Assistant message" })
				: assistantMessages(page).first();
			await openActivity(reply);
			await rows(reply).first().click();
			const output = reply.getByRole("region", { name: "Output" });
			const table = output.getByRole("table").first();
			await expect(table.getByRole("link")).toHaveCount(5);
			await animationsFinished(reply);

			// Of the elements around the table, only its container is too narrow.
			const { scrollers, outside } = await table.evaluate((element) => {
				const scrollers: (string | undefined)[] = [];
				let outside = false;
				for (let e = element.parentElement; e; e = e.parentElement) {
					if (e.scrollWidth > e.clientWidth && e.clientWidth > 0) {
						scrollers.push(e.dataset.slot);
					}
					const { left, right } = e.getBoundingClientRect();
					if (left < 0 || right > window.innerWidth) outside = true;
				}
				return { scrollers, outside };
			});
			expect(scrollers).toEqual(["table-container"]);
			expect(outside).toBe(false);
			expect(
				await page.evaluate(() => document.body.scrollWidth),
			).toBeLessThanOrEqual(size.width);

			const last = table.getByRole("columnheader", { name: "notes" });
			await last.scrollIntoViewIfNeeded();
			await expect(last).toBeInViewport({ ratio: 1 });
		}
	}
});

const FOUND_DOCUMENTS: Call = {
	toolName: "search_project_documents",
	input: { query: "ferry" },
	output: {
		query: "ferry",
		results: Array.from({ length: 2 }, (_, i) => ({
			documentId: `5e0c7a52-3c1f-4d0e-9a55-0f6f3f1f2f1${i}`,
			name: `2026-12-0${i}-${"interview-transcripts-".repeat(4)}final.md`,
			offset: 18_250,
			snippet: `…${LONG_QUERY}, ${LONG_QUERY}…`,
			citationMarker: citeMarker([`turn0file${i}`]),
		})),
	},
};

test("gives the snippets of the documents found the widest column", async ({
	page,
	api,
}) => {
	const { conversationId } = await importCalls(api, [FOUND_DOCUMENTS]);
	await page.setViewportSize(WIDE);
	await page.goto(`/c/${conversationId}`);
	const reply = assistantMessages(page).first();
	await openActivity(reply);
	await rows(reply).first().click();
	const output = reply.getByRole("region", { name: "Output" });
	await expect(output.getByText("turn0file1", { exact: true })).toBeVisible();
	await animationsFinished(reply);
	const widths = await output.getByRole("columnheader").evaluateAll((headers) =>
		headers.map((header) => ({
			name: header.textContent,
			width: header.getBoundingClientRect().width,
		})),
	);
	expect(widths).toHaveLength(5);
	const others = widths.filter(({ name }) => name !== "snippet");
	const snippet = widths.find(({ name }) => name === "snippet");
	expect(snippet?.width).toBeGreaterThan(
		1.25 * Math.max(...others.map(({ width }) => width)),
	);
	// It all fits without scrolling.
	expect(
		await output
			.locator("[data-slot=table-container]")
			.evaluateAll((all) => all.map((e) => e.scrollWidth - e.clientWidth)),
	).toEqual([0, 0]);
});

// The radii of the top and the bottom corners, left then right.
function corners(heading: Locator) {
	return heading.evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			top: [style.borderTopLeftRadius, style.borderTopRightRadius],
			bottom: [style.borderBottomLeftRadius, style.borderBottomRightRadius],
		};
	});
}

test("squares off the bottom corners of a heading while it is open", async ({
	page,
	api,
}) => {
	const { conversationId } = await importCalls(api);
	await page.goto(`/c/${conversationId}`);
	const reply = assistantMessages(page).first();
	const group = reply.locator("button[aria-expanded]").first();
	const call = rows(reply).first();

	// Opens the group, then the call inside it, and closes them again.
	const closed: Awaited<ReturnType<typeof corners>>[] = [];
	for (const heading of [group, call]) {
		const rounded = await corners(heading);
		expect(rounded.bottom).toEqual(rounded.top);
		expect(rounded.top).not.toContain("0px");
		closed.push(rounded);
		await heading.click();
		await expect(heading).toHaveAttribute("aria-expanded", "true");
		await expect
			.poll(() => corners(heading))
			.toEqual({ top: rounded.top, bottom: ["0px", "0px"] });
	}
	for (const [i, heading] of [call, group].entries()) {
		await heading.click();
		await expect(heading).toHaveAttribute("aria-expanded", "false");
		await expect.poll(() => corners(heading)).toEqual(closed[1 - i]);
	}
});

test("keeps the rows with token counts whole in the generation details", async ({
	page,
	api,
	llm,
}) => {
	const { conversationId, messageIds } = await importCalls(api);
	llm.usage = () => ({
		prompt_tokens: 123_456,
		completion_tokens: 92,
		prompt_tokens_details: { cached_tokens: 100_000 },
	});
	llm.reply("On Mondays.");
	await sendMessage(api, conversationId, messageIds.reply ?? null, "And when?");
	await waitForConversation(api, conversationId);

	for (const size of [WIDE, NARROW, NARROWEST]) {
		await page.setViewportSize(size);
		await page.goto(`/c/${conversationId}`);
		const details = await openGenerationDetails(
			page,
			assistantMessages(page).last(),
		);
		await details.getByRole("tab", { name: "Steps" }).click();
		const sheetInput = details.getByRole("list", { name: "Input" });
		await expect(rows(sheetInput).first()).toContainText("cached");
		await expectRowsWhole(sheetInput, CALLS.length);

		await details.getByRole("link", { name: /open/i }).click();
		const main = page.locator("main");
		await main.getByRole("tab", { name: "Steps" }).click();
		await expectRowsWhole(
			main.getByRole("list", { name: "Input" }),
			CALLS.length,
		);
	}
});

test("keeps a running call and the link to a raw response whole on a narrow screen", async ({
	page,
	api,
	llm,
	site,
}) => {
	await page.setViewportSize(NARROWEST);
	const path = `/slow/${"season-2026-12-".repeat(8)}`;
	site.page(path, "Ferries", "text/plain; charset=utf-8");
	const release = site.hold(path);
	const conversation = await createConversation(api, { title: "Slow" });
	llm.replyToolCalls([
		{ name: "web_fetch", arguments: { url: site.url(path) } },
	]);
	llm.reply("Done reading.");
	await sendMessage(api, conversation.id, null, "Read it.", {
		tools: { web_fetch: {} },
	});
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await expect(rows(reply).first()).toContainText("Running");
	await expectRowsWhole(reply, 1);
	release();

	await expect(reply).toHaveAttribute("aria-busy", "false");
	await openActivity(reply);
	await rows(reply).first().click();
	const link = reply.getByRole("link", { name: /^Open the raw response/ });
	const [frame, box] = await boxesOf(link.locator("xpath=.."), link);
	expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width - 12);
	expect(await isCut(link)).toBe(false);
});

test("aligns the tokens with the heading of a fold", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Folds" });
	llm.replyToolCalls([{ name: "web_fetch", arguments: { url: "none" } }]);
	llm.reply("Looked up.");
	await sendMessage(api, conversation.id, null, "Look it up.", {
		tools: { web_fetch: {} },
	});
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	const details = await openGenerationDetails(
		page,
		assistantMessages(page).last(),
	);
	await details.getByRole("tab", { name: "Steps" }).click();
	const fold = details.getByRole("button", { name: /^Same as step 1/ });
	const [label, tokens] = await boxesOf(
		fold,
		fold.locator("xpath=following-sibling::span"),
	);
	expect(
		Math.abs(label.y + label.height / 2 - (tokens.y + tokens.height / 2)),
	).toBeLessThan(1);
});

test("leaves a fold in place while it is used as its tokens arrive", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await createConversation(api, { title: "Folds" });
	llm.replyToolCalls([{ name: "web_fetch", arguments: { url: "none" } }]);
	llm.reply("Looked up.");
	await sendMessage(api, conversation.id, null, "Look it up.", {
		tools: { web_fetch: {} },
	});
	await waitForConversation(api, conversation.id);
	const { promise: held, resolve: release } = Promise.withResolvers<void>();
	await page.route("**/tokens", async (route) => {
		await held;
		await route.continue();
	});
	await page.goto(`/c/${conversation.id}`);
	const details = await openGenerationDetails(
		page,
		assistantMessages(page).last(),
	);
	await details.getByRole("tab", { name: "Steps" }).click();
	const fold = details.getByRole("button", { name: /^Same as step 1/ });
	const tokens = fold.locator("xpath=following-sibling::span");
	await expect(fold).toBeVisible();
	await animationsFinished(details);
	await expect(tokens).toHaveCount(0);

	// Pressed before the tokens arrive, released after.
	await fold.hover();
	await page.mouse.down();
	await expect(fold).toBeFocused();
	await animationsFinished(fold);
	const before = await fold.boundingBox();
	release();
	await expect(tokens).toBeVisible();
	await expect(fold).toBeFocused();
	expect(await fold.boundingBox()).toEqual(before);
	await page.mouse.up();
	await expect(fold).toHaveAttribute("aria-expanded", "true");
});
