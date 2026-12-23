import type { Page } from "@playwright/test";
import { expect, test } from "../src/fixtures.ts";
import { assistantMessages, send } from "../src/ui.ts";

const SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>';

// The URLs the page's Content-Security-Policy has refused to load.
async function recordBlocked(page: Page): Promise<string[]> {
	const blocked: string[] = [];
	await page.exposeFunction("reportBlocked", (uri: string) => {
		blocked.push(uri);
	});
	await page.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (event) => {
			const report: unknown = Reflect.get(window, "reportBlocked");
			if (typeof report === "function") report(event.blockedURI);
		});
	});
	return blocked;
}

test("does not request the images of a reply", async ({ page, llm, site }) => {
	site.page("/cat.svg", SVG, "image/svg+xml");
	const url = site.directUrl("/cat.svg?q=secret");
	llm.reply(`Look: ![A cat](${url}) done.`);
	await page.goto("/");
	await send(page, "Show a cat");
	const message = assistantMessages(page);
	await expect(message).toContainText("done.");
	const link = message.getByRole("link", { name: "A cat" });
	await expect(link).toHaveAttribute("href", url);
	await expect(link).toHaveAttribute("target", "_blank");
	await expect(message.getByRole("img")).toHaveCount(0);
	expect(site.requestsTo("/cat.svg")).toBe(0);
});

test("does not request the images of a Mermaid diagram", async ({
	page,
	llm,
	site,
}) => {
	site.page("/node.svg", SVG, "image/svg+xml");
	const url = site.directUrl("/node.svg");
	const blocked = await recordBlocked(page);
	llm.reply(
		[
			"```mermaid",
			"flowchart TD",
			`  A@{ img: "${url}", label: "Pictured", w: 60, h: 60 }`,
			"  A --> B[Finish]",
			"```",
		].join("\n"),
	);
	await page.goto("/");
	await send(page, "Draw it");
	const diagram = assistantMessages(page).locator("[data-mermaid-diagram] svg");
	await expect(diagram).toContainText("Finish");
	// The diagram does refer to the image; the page's policy stops it.
	await expect(diagram.locator("image")).toHaveAttribute("href", url);
	await expect.poll(() => blocked).toContain(url);
	expect(site.requestsTo("/node.svg")).toBe(0);
});
