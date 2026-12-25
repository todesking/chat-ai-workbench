import type { Locator } from "@playwright/test";
import { createConversation } from "../src/api.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { e2eConfig } from "../src/server.ts";
import { assistantMessages, send, sidebar } from "../src/ui.ts";

// Two of the pages below exceed it, and one does not.
const THRESHOLD = 2500;

useServerConfig((llmURL) => {
	const config = e2eConfig(llmURL);
	return {
		...config,
		presets: config.presets.map((preset) => ({
			...preset,
			settings: {
				...preset.settings,
				tools: { web_fetch: {} },
				elideToolResultsThreshold: THRESHOLD,
			},
		})),
	};
});

const SENTENCE =
	"The ferries leave the harbour in the morning and come back before the wind rises in the afternoon. ";

function pageHtml(title: string): string {
	const paragraph = `<p>${SENTENCE.repeat(8)}</p>`;
	return `<!doctype html><html><head><title>${title}</title></head><body><article><h1>${title}</h1>${paragraph.repeat(10)}</article></body></html>`;
}

// The count and the link are in one row, whole and within the reply.
async function expectWhole(reply: Locator, note: Locator) {
	const link = reply.getByRole("button", { name: "Details", exact: true });
	// The layout follows a change of the view's size with a delay.
	await expect(async () => {
		const [article, noteBox, linkBox] = await Promise.all(
			[reply, note, link].map((locator) => locator.boundingBox()),
		);
		if (!article || !noteBox || !linkBox) throw new Error("Not visible");
		expect(noteBox.x).toBeGreaterThanOrEqual(0);
		expect(linkBox.x).toBeGreaterThanOrEqual(noteBox.x + noteBox.width);
		expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(
			article.x + article.width,
		);
		expect(linkBox.y).toBeCloseTo(noteBox.y, 0);
	}).toPass({ timeout: 5000 });
}

test("tells how many old tool results a reply was written without, and which", async ({
	api,
	llm,
	page,
	site,
}) => {
	const { id } = await createConversation(api, { title: "Ferries" });
	await page.goto(`/c/${id}`);
	const replies = assistantMessages(page);
	const ask = async (name: string) => {
		site.page(`/${name}`, pageHtml(`Page ${name}`));
		llm.replyToolCalls([
			{ name: "web_fetch", arguments: { url: site.url(`/${name}`) } },
		]);
		llm.reply(`Read ${name}.`);
		await send(page, `Read the page ${name}`);
		await expect(replies.getByText(`Read ${name}.`)).toBeVisible();
		await expect(replies.last()).toHaveAttribute("aria-busy", "false");
	};

	await ask("one");
	await ask("two");
	await expect(
		replies.nth(1).getByRole("button", {
			name: "1 older tool result left out",
		}),
	).toBeVisible();
	await ask("three");
	const last = replies.nth(2);
	const note = last.getByRole("button", {
		name: "2 older tool results left out",
	});
	await expect(note).toBeVisible();
	await expect(replies.first().getByText("left out")).toHaveCount(0);

	const { width, height } = page.viewportSize() ?? { width: 1280, height: 720 };
	await expectWhole(last, note);
	await page.setViewportSize({ width: 320, height: 700 });
	await expect(sidebar(page)).toBeHidden();
	await expectWhole(last, note);
	await page.setViewportSize({ width, height });

	await last.getByRole("button", { name: "Details", exact: true }).click();
	const details = page.getByRole("dialog", { name: "Generation details" });
	await details.getByRole("tab", { name: "Steps" }).click();
	// The last request; the page left out since the reply before is folded.
	const elided = details.getByRole("region", { name: "Elided" });
	await expect(elided).toHaveCount(1);
	await details.getByRole("button", { name: /^Same as step 1/ }).click();
	await expect(elided).toHaveCount(2);
	await expect(elided.first()).toContainText("removed to save context");
	await elided.first().getByRole("button", { name: "Original part" }).click();
	await expect(elided.first()).toContainText("Page one");
});
