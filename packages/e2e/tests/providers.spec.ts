import { readFileSync, writeFileSync } from "node:fs";
import { resolveDataPaths } from "@caw/core";
import type { Page } from "@playwright/test";
import { expect, test } from "../src/fixtures.ts";
import { configJson } from "../src/server.ts";

const API_KEY = "sk-e2e-direct-key-6c1f0b2e";

// The key is neither in the page's text and markup nor in any field's value.
async function expectKeyHidden(page: Page) {
	expect(await page.locator("body").textContent()).not.toContain(API_KEY);
	expect(await page.content()).not.toContain(API_KEY);
	const values = await page.evaluate(() =>
		[
			...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
				"input, textarea",
			),
		].map((field) => field.value),
	);
	expect(values.join("\n")).not.toContain(API_KEY);
}

test("never shows a directly entered API key", async ({
	page,
	server,
	llm,
}) => {
	const bodies: Promise<string>[] = [];
	page.on("response", (response) => {
		if (!new URL(response.url()).pathname.startsWith("/api/")) return;
		if (response.headers()["content-type"]?.includes("text/event-stream")) {
			return;
		}
		bodies.push(response.text().catch(() => ""));
	});

	await page.goto("/settings/providers");
	await page.getByRole("button", { name: "Add provider" }).click();
	const add = page.getByRole("dialog", { name: "Add provider" });
	await add.getByLabel("Name", { exact: true }).fill("keyed");
	await add.getByLabel("Type", { exact: true }).click();
	await page.getByRole("option", { name: "OpenAI-compatible" }).click();
	await add.getByLabel("Base URL", { exact: true }).fill(llm.url);
	await expect(add.getByLabel("API key source", { exact: true })).toHaveText(
		"Enter directly",
	);
	await add.getByLabel("API key", { exact: true }).fill(API_KEY);
	await add.getByRole("button", { name: "Save" }).click();
	await expect(add).toBeHidden();

	const item = page.getByRole("listitem", { name: "keyed" });
	await expect(item.getByText("Connected: 1 model available")).toBeVisible();
	await expectKeyHidden(page);

	const checkEditor = async () => {
		await item.getByRole("button", { name: "Edit" }).click();
		const edit = page.getByRole("dialog", { name: "Edit keyed" });
		const field = edit.getByLabel("API key", { exact: true });
		await expect(field).toHaveValue("");
		await expect(field).toHaveAttribute("placeholder", "Set");
		await expectKeyHidden(page);
		await edit.getByRole("button", { name: "Cancel" }).click();
		await expect(edit).toBeHidden();
	};
	await checkEditor();

	await page.reload();
	await item.getByRole("button", { name: "Test connection" }).click();
	await expect(item.getByText("Connected: 1 model available")).toBeVisible();
	await expectKeyHidden(page);
	await checkEditor();

	const texts = await Promise.all(bodies);
	expect(texts.length).toBeGreaterThan(0);
	for (const text of texts) expect(text).not.toContain(API_KEY);
	// The key was saved, so the hiding is not for want of it.
	const { secretsPath } = resolveDataPaths({
		dataDir: server.dataDir,
		env: {},
	});
	expect(readFileSync(secretsPath, "utf8")).toContain(API_KEY);
});

test("shows a banner while config.json is broken", async ({
	page,
	server,
	llm,
	serverConfig,
}) => {
	// The status is polled every 10 s.
	test.slow();
	const banner = page
		.getByRole("alert")
		.filter({ hasText: "The configuration file could not be loaded" });
	await page.goto("/");
	await expect(
		page.getByRole("heading", { name: "New chat", level: 1 }),
	).toBeVisible();
	await expect(banner).toHaveCount(0);

	writeFileSync(server.configPath, "{ broken");
	await expect(banner).toBeVisible({ timeout: 15_000 });
	await expect(banner).toContainText(server.configPath);

	writeFileSync(server.configPath, configJson(serverConfig(llm.url)));
	await expect(banner).toBeHidden({ timeout: 15_000 });
});
