import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDataPaths } from "@caw/core";
import { type Config, ConfigSchema } from "@caw/shared";
import type { Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	createConversation,
	getConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { configJson, e2eConfig, PROVIDER } from "../src/server.ts";
import { assistantMessages, chooseRegenerate, send } from "../src/ui.ts";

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

test("keeps a conversation going after its provider is renamed", async ({
	page,
	server,
	llm,
	api,
}) => {
	llm.reply("First answer");
	const conversation = await createConversation(api, { title: "Renamed" });
	await sendMessage(api, conversation.id, null, "First question");
	await waitForConversation(api, conversation.id);

	await page.goto("/settings/providers");
	await page
		.getByRole("listitem", { name: PROVIDER })
		.getByRole("button", { name: "Edit" })
		.click();
	const edit = page.getByRole("dialog", { name: `Edit ${PROVIDER}` });
	await expect(edit.getByLabel("ID", { exact: true })).toBeDisabled();
	await edit.getByLabel("Name", { exact: true }).fill("Local LLM");
	await edit.getByRole("button", { name: "Save" }).click();
	await expect(edit).toBeHidden();
	const item = page.getByRole("listitem", { name: "Local LLM" });
	await expect(item.getByText(`ID: ${PROVIDER}`)).toBeVisible();
	const saved = ConfigSchema.parse(
		JSON.parse(readFileSync(server.configPath, "utf8")),
	);
	expect(saved.providers[PROVIDER]?.name).toBe("Local LLM");

	await page.goto(`/c/${conversation.id}`);
	await expect(page.getByText("First answer")).toBeVisible();
	llm.reply("Second answer");
	await send(page, "Second question");
	await expect(assistantMessages(page).nth(1)).toContainText("Second answer");
	expect(llm.requestsOf("reply").map((r) => r.lastUserText)).toEqual([
		"First question",
		"Second question",
	]);

	// The new reply's generation records the provider under its ID, with the
	// display name of the time.
	const { messages } = await waitForConversation(api, conversation.id);
	const generationId = messages.at(-1)?.generation?.id;
	if (generationId === undefined) throw new Error("No generation");
	const generation = await parseResponse(
		api.api.generations[":id"].$get({ param: { id: generationId } }),
	);
	expect(generation.provider).toBe(PROVIDER);
	expect(generation.providerSnapshot.name).toBe("Local LLM");
	expect((await getConversation(api, conversation.id)).messages).toHaveLength(
		4,
	);
});

test("shows a banner while config.json is broken", async ({
	page,
	server,
	llm,
	serverConfig,
}) => {
	const banner = page
		.getByRole("alert")
		.filter({ hasText: "The configuration file could not be loaded" });
	await page.goto("/");
	await expect(
		page.getByRole("heading", { name: "New chat", level: 1 }),
	).toBeVisible();
	await expect(banner).toHaveCount(0);

	writeFileSync(server.configPath, "{ broken");
	await expect(banner).toBeVisible();
	await expect(banner).toContainText(server.configPath);

	writeFileSync(server.configPath, configJson(serverConfig(llm.url)));
	await expect(banner).toBeHidden();
});

test("lists the schema violations of config.json until they are fixed", async ({
	page,
	server,
	llm,
	serverConfig,
}) => {
	const config = serverConfig(llm.url);
	const banner = page
		.getByRole("alert")
		.filter({ hasText: "The configuration file could not be loaded" });
	await page.goto("/");
	await expect(
		page.getByRole("heading", { name: "New chat", level: 1 }),
	).toBeVisible();

	const broken = {
		...config,
		providers: { ...config.providers, bad: { type: "no-such-type" } },
		presets: [{ ...config.presets[0], name: 1 }],
	};
	writeFileSync(server.configPath, JSON.stringify(broken));
	await expect(banner.getByRole("listitem")).toHaveText([
		/^providers\.bad\.type: ./,
		/^presets\.0\.name: ./,
	]);

	// Fixing one leaves the other.
	writeFileSync(
		server.configPath,
		JSON.stringify({ ...broken, presets: config.presets }),
	);
	await expect(banner.getByRole("listitem")).toHaveText([
		/^providers\.bad\.type: ./,
	]);

	writeFileSync(server.configPath, configJson(config));
	await expect(banner).toBeHidden();
});

// How editors save a file: in place, by replacing it with a new one, or by
// moving it away first and writing a new one.
const saves: { name: string; save: (path: string, text: string) => void }[] = [
	{ name: "in place", save: writeFileSync },
	{
		name: "by replacing the file",
		save: (path, text) => {
			writeFileSync(`${path}.tmp`, text);
			renameSync(`${path}.tmp`, path);
		},
	},
	{
		name: "with the old file moved away",
		save: (path, text) => {
			renameSync(path, `${path}~`);
			writeFileSync(path, text);
			rmSync(`${path}~`);
		},
	},
];

for (const { name, save } of saves) {
	test(`shows config.json as edited when it is saved ${name}`, async ({
		page,
		server,
		llm,
		serverConfig,
	}) => {
		const config = serverConfig(llm.url);
		const presets = page
			.getByRole("list", { name: "Presets" })
			.getByRole("listitem");
		await page.goto("/settings/presets");
		await expect(presets).toHaveCount(1);
		await expect(presets).toContainText("Fake");
		// Saved twice, as the first save may replace the file being watched.
		for (const presetName of ["Edited", "Edited again"]) {
			save(
				server.configPath,
				configJson({
					...config,
					presets: config.presets.map((p) => ({ ...p, name: presetName })),
				}),
			);
			await expect(
				presets.getByText(presetName, { exact: true }),
			).toBeVisible();
		}
		await expect(page.getByRole("alert")).toHaveCount(0);
	});
}

test.describe("with an API key from a command", () => {
	// The command prints this file, as one giving out tokens that expire would
	// print the current one.
	const tokenPath = join(tmpdir(), `caw-e2e-token-${process.pid}`);

	test.afterEach(() => rmSync(tokenPath, { force: true }));

	useServerConfig(
		(llmURL): Config => ({
			...e2eConfig(llmURL),
			providers: {
				[PROVIDER]: {
					type: "openai-compatible",
					baseURL: llmURL,
					apiKey: { command: ["/bin/cat", tokenPath] },
				},
			},
		}),
	);

	test("fails once when the token has expired and then uses a new one", async ({
		page,
		llm,
		api,
	}) => {
		const conversation = await createConversation(api, { title: "Token" });
		writeFileSync(tokenPath, "token-1\n");
		llm.apiKey = "token-1";
		llm.reply("First answer");
		await page.goto(`/c/${conversation.id}`);
		await send(page, "First question");
		await expect(assistantMessages(page)).toContainText("First answer");

		writeFileSync(tokenPath, "token-2\n");
		llm.apiKey = "token-2";
		await send(page, "Second question");
		const second = assistantMessages(page).nth(1);
		await expect(second).toContainText("Expired API key");
		await expect(second).toHaveAttribute("aria-busy", "false");
		expect(llm.requestsOf("reply")).toHaveLength(2);

		llm.reply("Second answer");
		await chooseRegenerate(page, second);
		await expect(second.getByText("Second answer")).toBeVisible();
		await expect(second.getByText("2/2")).toBeVisible();
		expect(llm.requestsOf("reply")).toHaveLength(3);
	});
});

test.describe("with a ChatGPT sign-in on a narrow screen", () => {
	const email =
		"a.person.with.a.very.long.name@research.department.example.com";

	test.use({ viewport: { width: 390, height: 844 } });

	useServerConfig(
		(llmURL): Config => ({
			...e2eConfig(llmURL),
			providers: { plan: { type: "chatgpt" } },
		}),
	);

	test("shows the whole email address clear of the button", async ({
		page,
		server,
	}) => {
		const { chatgptAuthPath } = resolveDataPaths({
			dataDir: server.dataDir,
			env: {},
		});
		const now = Date.now();
		const signIn = {
			status: "signed-in",
			clientId: "client",
			subject: "subject",
			email,
			idToken: "id-token",
			accessToken: "access-token",
			refreshToken: "refresh-token",
			expiresAt: now + 24 * 60 * 60 * 1000,
			earliestRefreshAt: now + 12 * 60 * 60 * 1000,
			scopes: [],
			savedAt: now,
		};
		writeFileSync(
			chatgptAuthPath,
			JSON.stringify({ providers: { plan: signIn } }),
			{ mode: 0o600 },
		);
		await page.goto("/settings/providers");
		const item = page.getByRole("listitem", { name: "plan" });
		const state = item.getByRole("status", {
			name: "ChatGPT sign-in of plan",
		});
		await expect(state).toHaveText(`Signed in as ${email}`);
		const button = await item
			.getByRole("button", { name: "Sign out" })
			.boundingBox();
		if (button === null) throw new Error("No button");
		// The text's own boxes, as it may overflow its element's.
		const right = await state.evaluate((element) => {
			const range = document.createRange();
			range.selectNodeContents(element);
			return Math.max(...[...range.getClientRects()].map((r) => r.right));
		});
		expect(right).toBeLessThanOrEqual(button.x);
	});
});
