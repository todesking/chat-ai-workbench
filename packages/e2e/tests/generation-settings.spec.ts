import type { Config } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import { parseResponse } from "hono/client";
import {
	type ApiClient,
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm, LlmRequest } from "../src/fake-llm.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import {
	DEFAULT_PRESET_ID,
	e2eConfig,
	MODEL,
	PROVIDER,
} from "../src/server.ts";
import {
	animationsFinished,
	assistantMessages,
	chooseModel,
	chooseRegenerate,
	composer,
	messageBox,
	modelField,
	modelOptions,
	modelSearch,
	openComposerSettings,
	openGenerationDetails,
	send,
	userMessages,
} from "../src/ui.ts";

// A conversation with "Question" and its reply, opened.
async function openConversation(page: Page, api: ApiClient, llm: FakeLlm) {
	const conversation = await createConversation(api, { title: "Settings" });
	llm.reply("Answer one");
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id);
	await page.goto(`/c/${conversation.id}`);
	await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	return conversation;
}

function systemPrompt(request: LlmRequest | undefined): unknown {
	const messages = request?.body.messages;
	if (!Array.isArray(messages)) return undefined;
	const system: unknown = messages.find(
		(m: unknown) =>
			typeof m === "object" && m !== null && "role" in m && m.role === "system",
	);
	return typeof system === "object" && system !== null && "content" in system
		? system.content
		: undefined;
}

function lastReplyRequest(llm: FakeLlm): LlmRequest | undefined {
	return llm.requestsOf("reply").at(-1);
}

test("does not send the typed message when the composer settings are applied", async ({
	page,
	api,
	llm,
}) => {
	const conversation = await openConversation(page, api, llm);
	await messageBox(page).fill("Typed but not sent");

	const byClick = await openComposerSettings(page);
	await byClick.getByLabel("System prompt").fill("Clicked prompt");
	await byClick.getByRole("button", { name: "Apply" }).click();
	await expect(byClick).toBeHidden();
	await expect(messageBox(page)).toHaveValue("Typed but not sent");

	const byEnter = await openComposerSettings(page);
	await byEnter.getByLabel("System prompt").fill("Entered prompt");
	await byEnter.getByLabel("Temperature").fill("0.5");
	await byEnter.getByLabel("Temperature").press("Enter");
	await expect(byEnter).toBeHidden();
	await expect(messageBox(page)).toHaveValue("Typed but not sent");

	// Sending now posts the message once, with the applied settings.
	llm.reply("Answer two");
	await composer(page).getByRole("button", { name: "Send" }).click();
	await expect(
		assistantMessages(page).nth(1).getByText("Answer two"),
	).toBeVisible();
	await expect(messageBox(page)).toHaveValue("");
	await expect(userMessages(page)).toHaveCount(2);
	const saved = await waitForConversation(api, conversation.id);
	expect(saved.messages.filter((m) => m.role === "user")).toHaveLength(2);
	expect(llm.requestsOf("reply")).toHaveLength(2);
	expect(systemPrompt(lastReplyRequest(llm))).toBe("Entered prompt");
	expect(lastReplyRequest(llm)?.body.temperature).toBe(0.5);
});

test("regenerates with a changed system prompt and keeps it on the branch", async ({
	page,
	api,
	llm,
}) => {
	await openConversation(page, api, llm);
	const reply = assistantMessages(page).first();
	expect(systemPrompt(lastReplyRequest(llm))).toBeUndefined();

	await chooseRegenerate(page, reply, "Regenerate with changes…");
	const dialog = page.getByRole("dialog", { name: "Regenerate with changes" });
	await dialog.getByLabel("System prompt").fill("Answer like a pirate.");
	llm.reply("Arr, answer two");
	await dialog.getByRole("button", { name: "Regenerate" }).click();
	await expect(dialog).toBeHidden();
	await expect(reply.getByText("Arr, answer two")).toBeVisible();
	await expect(reply.getByText("2/2")).toBeVisible();
	expect(systemPrompt(lastReplyRequest(llm))).toBe("Answer like a pirate.");

	llm.reply("Arr, follow-up");
	await send(page, "Follow-up");
	await expect(
		assistantMessages(page).nth(1).getByText("Arr, follow-up"),
	).toBeVisible();
	expect(lastReplyRequest(llm)?.lastUserText).toBe("Follow-up");
	expect(systemPrompt(lastReplyRequest(llm))).toBe("Answer like a pirate.");
});

test("shows the model of the branch shown in the composer", async ({
	page,
	api,
	llm,
}) => {
	llm.models = [MODEL, "other-model"];
	await openConversation(page, api, llm);
	const reply = assistantMessages(page).first();
	const composerModel = composer(page).getByText(MODEL, { exact: true });
	const composerOther = composer(page).getByText("other-model", {
		exact: true,
	});
	await expect(composerModel).toBeVisible();

	await chooseRegenerate(page, reply, "Regenerate with changes…");
	const dialog = page.getByRole("dialog", { name: "Regenerate with changes" });
	await chooseModel(page, dialog, "other-model");
	await dialog.getByRole("button", { name: "Regenerate" }).click();
	await expect(reply.getByText("2/2")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expect(composerOther).toBeVisible();
	await expect(composerModel).toHaveCount(0);

	await reply.getByRole("button", { name: "Previous version" }).click();
	await expect(reply.getByText("1/2")).toBeVisible();
	await expect(composerModel).toBeVisible();
	await expect(composerOther).toHaveCount(0);

	await reply.getByRole("button", { name: "Next version" }).click();
	await expect(composerOther).toBeVisible();
});

test("shows the extra body in the request body of the raw data", async ({
	page,
	api,
	llm,
}) => {
	await openConversation(page, api, llm);
	const dialog = await openComposerSettings(page);
	await dialog
		.getByLabel("Extra body")
		.fill('{ "e2e_flag": "extra-body-value" }');
	await dialog.getByRole("button", { name: "Apply" }).click();
	await expect(dialog).toBeHidden();

	llm.reply("Answer with extra body");
	await send(page, "With extra body");
	const reply = assistantMessages(page).nth(1);
	await expect(reply.getByText("Answer with extra body")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	expect(lastReplyRequest(llm)?.body.e2e_flag).toBe("extra-body-value");

	const details = await openGenerationDetails(page, reply);
	await details.getByRole("tab", { name: "Steps" }).click();
	await details.getByRole("tab", { name: "Raw data" }).click();
	const body = details.getByRole("region", { name: "Request body" });
	await expect(body).toContainText('"e2e_flag": "extra-body-value"');
});

const OTHER_PROVIDER = "other";
const DETAILED_PRESET_ID = "e2e-detailed";

function twoProviderConfig(llmURL: string): Config {
	const config = e2eConfig(llmURL);
	return {
		...config,
		providers: {
			...config.providers,
			[OTHER_PROVIDER]: { type: "openai-compatible", baseURL: llmURL },
		},
		presets: [
			...(config.presets ?? []),
			{
				id: DETAILED_PRESET_ID,
				name: "Detailed",
				settings: {
					provider: OTHER_PROVIDER,
					model: "detailed-model",
					system: "Be detailed.",
					params: { temperature: 0.3, maxOutputTokens: 500 },
					extraBody: { detail: true },
				},
			},
		],
	};
}

test.describe("with two providers and presets", () => {
	useServerConfig(twoProviderConfig);

	test("empties the model when the provider changes and applies a preset whole", async ({
		page,
		llm,
	}) => {
		llm.models = [MODEL, "detailed-model"];
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const provider = dialog.getByLabel("Provider", { exact: true });
		await expect(provider).toHaveText(PROVIDER);
		await expect(modelField(dialog)).toHaveText(MODEL);
		await dialog.getByLabel("System prompt").fill("Typed prompt");

		await provider.click();
		await page.getByRole("option", { name: OTHER_PROVIDER }).click();
		await expect(provider).toHaveText(OTHER_PROVIDER);
		await expect(modelField(dialog)).toHaveText("Choose a model");
		await expect(dialog.getByLabel("System prompt")).toHaveValue(
			"Typed prompt",
		);

		await dialog.getByLabel("Preset", { exact: true }).click();
		await page.getByRole("option", { name: "Detailed" }).click();
		await expect(dialog.getByLabel("Preset", { exact: true })).toHaveText(
			"Detailed",
		);
		await expect(provider).toHaveText(OTHER_PROVIDER);
		await expect(modelField(dialog)).toHaveText("detailed-model");
		await expect(dialog.getByLabel("System prompt")).toHaveValue(
			"Be detailed.",
		);
		await expect(dialog.getByLabel("Temperature")).toHaveValue("0.3");
		await expect(dialog.getByLabel("Max output tokens")).toHaveValue("500");
		await expect(dialog.getByLabel("Extra body")).toHaveValue(/"detail": true/);

		await dialog.getByLabel("Preset", { exact: true }).click();
		await page.getByRole("option", { name: "Fake" }).click();
		await expect(provider).toHaveText(PROVIDER);
		await expect(modelField(dialog)).toHaveText(MODEL);
		await expect(dialog.getByLabel("System prompt")).toHaveValue("");
		await expect(dialog.getByLabel("Temperature")).toHaveValue("");
		await expect(dialog.getByLabel("Extra body")).toHaveValue("");
	});
});

test.describe("with a provider that declares its options", () => {
	const PLAN = "plan";

	// Not signed in, so the reply fails before anything is sent to OpenAI.
	useServerConfig((llmURL): Config => {
		const config = e2eConfig(llmURL);
		return {
			...config,
			providers: {
				...config.providers,
				[PLAN]: { type: "chatgpt", models: ["plan-model"] },
			},
		};
	});

	test("generates with an option chosen in its field", async ({
		page,
		api,
	}) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		await expect(dialog.getByLabel("Temperature")).toBeVisible();
		await expect(dialog.getByLabel("textVerbosity")).toBeHidden();
		await dialog.getByLabel("Provider", { exact: true }).click();
		await page.getByRole("option", { name: PLAN }).click();
		// The model list cannot be requested, so only the configured model is
		// offered.
		await modelField(dialog).click();
		await expect(modelOptions(page)).toHaveText(["plan-model"]);
		await modelOptions(page).click();
		await expect(dialog.getByLabel("Temperature")).toBeHidden();

		await dialog.getByLabel("textVerbosity").click();
		await page.getByRole("option", { name: "high" }).click();
		await dialog.getByRole("button", { name: "Apply" }).click();
		await expect(dialog).toBeHidden();
		await send(page, "Question");
		await expect(
			assistantMessages(page).getByText(/is not signed in to ChatGPT/),
		).toBeVisible();

		const id = new URL(page.url()).pathname.replace("/c/", "");
		const { messages } = await waitForConversation(api, id);
		const reply = messages.find((message) => message.role === "assistant");
		const generation = await parseResponse(
			api.api.generations[":id"].$get({
				param: { id: reply?.generation?.id ?? "" },
			}),
		);
		expect(generation.settings).toMatchObject({
			provider: PLAN,
			model: "plan-model",
			providerOptions: { openai: { textVerbosity: "high" } },
		});
	});
});

test("sends the first message of a new conversation with changed settings", async ({
	page,
	llm,
}) => {
	await page.goto("/");
	const preset = composer(page).getByRole("button", {
		name: "Preset",
		exact: true,
	});
	await expect(preset).toHaveText("Fake");
	const dialog = await openComposerSettings(page);
	await dialog.getByLabel("System prompt").fill("New conversation prompt");
	await dialog.getByLabel("Temperature").fill("0.7");
	await dialog.getByRole("button", { name: "Apply" }).click();
	await expect(dialog).toBeHidden();
	await expect(preset).toContainText("(modified)");

	llm.reply("First answer");
	await send(page, "First message");
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	await expect(
		assistantMessages(page).first().getByText("First answer"),
	).toBeVisible();
	const request = lastReplyRequest(llm);
	expect(request?.lastUserText).toBe("First message");
	expect(systemPrompt(request)).toBe("New conversation prompt");
	expect(request?.body.temperature).toBe(0.7);
	expect(request?.body.model).toBe(MODEL);
});

test("shows the composer settings' differences from the preset", async ({
	page,
}) => {
	await page.goto("/");
	const diffButton = composer(page).getByRole("button", {
		name: "View diff from the preset",
	});
	await expect(
		composer(page).getByRole("button", { name: "Preset", exact: true }),
	).toHaveText("Fake");
	await expect(diffButton).toBeHidden();
	const settings = await openComposerSettings(page);
	await settings.getByLabel("System prompt").fill("Changed prompt");
	await settings.getByLabel("Temperature").fill("0.7");
	await settings.getByRole("button", { name: "Apply" }).click();
	await expect(settings).toBeHidden();

	await diffButton.click();
	const dialog = page.getByRole("dialog", {
		name: 'Changes from preset "Fake"',
	});
	const table = dialog.getByRole("table", { name: "Settings differences" });
	await expect(table.getByRole("row")).toHaveText([
		/Setting.*Change.*Preset.*Next message/,
		/params\.temperature.*Added.*Unset.*0\.7/,
	]);
	await expect(
		dialog.getByRole("region", { name: "System prompt differences" }),
	).toContainText("Changed prompt");
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});

test.describe("the model field", () => {
	const listbox = (page: Page): Locator => page.getByRole("listbox");

	test("lists every model with the current one marked and in view", async ({
		page,
		api,
		llm,
	}) => {
		llm.models = Array.from(
			{ length: 60 },
			(_, i) => `model-${String(i).padStart(2, "0")}`,
		);
		await openConversation(page, api, llm);
		const dialog = await openComposerSettings(page);
		await chooseModel(page, dialog, "model-45");
		await expect(modelField(dialog)).toHaveText("model-45");

		await modelField(dialog).click();
		await expect(modelSearch(page)).toHaveValue("");
		await expect(modelOptions(page)).toHaveCount(60);
		const current = listbox(page).getByRole("option", {
			name: "model-45",
			exact: true,
		});
		await expect(current).toHaveAttribute("data-checked", "true");
		await expect(current).toHaveAttribute("aria-selected", "true");
		await expect(current).toBeInViewport();
		await expect(listbox(page).locator("[data-checked=true]")).toHaveCount(1);
	});

	test("narrows 500 models quickly", async ({ page, api, llm }) => {
		llm.models = [
			MODEL,
			...Array.from({ length: 500 }, (_, i) => `vendor-${i % 10}/model-${i}`),
		];
		await openConversation(page, api, llm);
		const dialog = await openComposerSettings(page);
		await modelField(dialog).click();
		await expect(modelOptions(page)).toHaveCount(501);

		const started = Date.now();
		await modelSearch(page).fill("vendor-3/model-423");
		await expect(modelOptions(page)).toHaveCount(1);
		const elapsed = Date.now() - started;
		await expect(modelOptions(page)).toHaveText("vendor-3/model-423");
		expect(elapsed).toBeLessThan(1000);

		await modelSearch(page).fill("model-42");
		// model-42 and model-420 to model-429.
		await expect(modelOptions(page)).toHaveCount(11);
		await expect(
			listbox(page).getByRole("group", { name: "vendor-2" }),
		).toBeVisible();
	});

	test("works with the keyboard alone", async ({ page, api, llm }) => {
		llm.models = [MODEL, "alpha-1", "alpha-2", "alpha-3", "beta-1"];
		await openConversation(page, api, llm);
		const dialog = await openComposerSettings(page);
		const field = modelField(dialog);
		const selected = listbox(page).locator("[aria-selected=true]");
		await field.focus();
		await page.keyboard.press("ArrowDown");
		await expect(modelSearch(page)).toBeFocused();

		await page.keyboard.type("alpha");
		await expect(modelOptions(page)).toHaveText([
			"alpha-1",
			"alpha-2",
			"alpha-3",
		]);
		await expect(selected).toHaveText('Use "alpha"');
		await page.keyboard.press("ArrowDown");
		await expect(selected).toHaveText("Clear the model");
		await page.keyboard.press("ArrowDown");
		await expect(selected).toHaveText("alpha-1");
		await page.keyboard.press("Control+n");
		await expect(selected).toHaveText("alpha-2");
		await page.keyboard.press("Control+n");
		await expect(selected).toHaveText("alpha-3");
		await page.keyboard.press("Control+p");
		await expect(selected).toHaveText("alpha-2");
		await page.keyboard.press("ArrowUp");
		await expect(selected).toHaveText("alpha-1");
		await page.keyboard.press("ArrowDown");
		await expect(selected).toHaveText("alpha-2");
		await page.keyboard.press("Enter");
		await expect(listbox(page)).toBeHidden();
		await expect(field).toHaveText("alpha-2");
		await expect(field).toBeFocused();

		await page.keyboard.press("ArrowDown");
		await expect(listbox(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(listbox(page)).toBeHidden();
		await expect(dialog).toBeVisible();
		await expect(field).toBeFocused();
		await expect(field).toHaveText("alpha-2");

		await dialog.getByRole("button", { name: "Apply" }).click();
		await expect(
			composer(page).getByText("alpha-2", { exact: true }),
		).toBeVisible();
	});

	// Presses `key` with the caret before the last word of `text`; returns what
	// the box then holds and where its caret is.
	async function editWith(
		page: Page,
		box: Locator,
		text: string,
		key: string,
	): Promise<{ value: string; selection: (number | null)[] }> {
		await box.fill(text);
		await box.evaluate((element, caret) => {
			if (!(element instanceof HTMLInputElement)) throw new Error("No input");
			element.setSelectionRange(caret, caret);
		}, text.lastIndexOf(" "));
		await page.keyboard.press(key);
		return box.evaluate((element) => {
			if (!(element instanceof HTMLInputElement)) throw new Error("No input");
			return {
				value: element.value,
				selection: [element.selectionStart, element.selectionEnd],
			};
		});
	}

	test("edits the search text with the keys of an ordinary text box", async ({
		page,
		llm,
	}) => {
		llm.models = [MODEL, "alpha-1", "alpha-2", "alpha-3"];
		await page.goto("/");
		const keys = [
			"Control+k",
			"Control+a",
			"Control+e",
			"Home",
			"End",
			"Meta+ArrowLeft",
			"Meta+ArrowRight",
		];
		const text = "alpha - 3";
		// The sidebar's search box: like the model list, nothing around it
		// scrolls, which Home and End would do instead of moving the caret.
		const sidebarSearch = page.getByRole("searchbox");
		const ordinary = new Map<string, Awaited<ReturnType<typeof editWith>>>();
		for (const key of keys) {
			ordinary.set(key, await editWith(page, sidebarSearch, text, key));
		}
		if (process.platform === "darwin") {
			// The keys do something, so comparing with them means something.
			expect(ordinary.get("Control+k")?.value).toBe("alpha -");
			for (const key of ["Control+a", "Home", "Meta+ArrowLeft"]) {
				expect(ordinary.get(key)?.selection, key).toEqual([0, 0]);
			}
			for (const key of ["Control+e", "End", "Meta+ArrowRight"]) {
				expect(ordinary.get(key)?.selection, key).toEqual([9, 9]);
			}
		}

		const dialog = await openComposerSettings(page);
		await modelField(dialog).click();
		await expect(modelOptions(page)).toHaveCount(4);
		const search = modelSearch(page);
		for (const key of keys) {
			expect(await editWith(page, search, text, key), key).toEqual(
				ordinary.get(key),
			);
		}

		// The keys that only move the caret leave the highlighted model alone.
		await search.fill("alpha");
		await expect(modelOptions(page)).toHaveCount(3);
		const selected = listbox(page).locator("[aria-selected=true]");
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
		await expect(selected).toHaveText("alpha-2");
		for (const key of keys.filter((key) => key !== "Control+k")) {
			await page.keyboard.press(key);
			await expect(selected).toHaveText("alpha-2");
		}
		await expect(search).toHaveValue("alpha");
	});

	test.describe("during an IME conversion", () => {
		// Opens the model list and starts converting text in its search box.
		async function startConversion(page: Page, llm: FakeLlm) {
			llm.models = [MODEL, "alpha-1", "alpha-2"];
			await page.goto("/");
			const dialog = await openComposerSettings(page);
			await modelField(dialog).click();
			await expect(modelOptions(page)).toHaveCount(3);
			const search = modelSearch(page);
			await search.fill("alpha");
			await expect(modelOptions(page)).toHaveCount(2);
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Input.imeSetComposition", {
				text: "-1",
				selectionStart: 2,
				selectionEnd: 2,
			});
			await expect(search).toHaveValue("alpha-1");
			await expect(modelOptions(page)).toHaveText(["alpha-1"]);
			// A key that goes to the IME.
			const press = (key: string, init: { ctrlKey?: boolean } = {}) =>
				search.dispatchEvent("keydown", {
					key,
					code: key,
					isComposing: true,
					...init,
				});
			return { dialog, search, cdp, press };
		}

		test("leaves the list to the conversion's keys", async ({ page, llm }) => {
			const { dialog, search, cdp, press } = await startConversion(page, llm);
			const selected = listbox(page).locator("[aria-selected=true]");
			await expect(selected).toHaveCount(1);
			const before = await selected.textContent();
			for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter"]) {
				await press(key);
				await expect(listbox(page)).toBeVisible();
				await expect(selected).toHaveText(before ?? "");
			}
			for (const key of ["n", "p"]) {
				await press(key, { ctrlKey: true });
				await expect(selected).toHaveText(before ?? "");
			}

			// Committing the conversion leaves the text to search and choose with.
			await cdp.send("Input.insertText", { text: "-2" });
			await expect(search).toHaveValue("alpha-2");
			await expect(modelOptions(page)).toHaveText(["alpha-2"]);
			await page.getByRole("option", { name: "alpha-2" }).click();
			await expect(modelField(dialog)).toHaveText("alpha-2");
		});

		test("keeps the list open when Escape cancels the conversion", async ({
			page,
			llm,
		}) => {
			const { dialog, search, cdp, press } = await startConversion(page, llm);
			await press("Escape");
			await animationsFinished(page.locator("body"));
			await expect(listbox(page)).toBeVisible();
			await expect(search).toBeFocused();
			await expect(search).toHaveValue("alpha-1");
			// The modal list hides the dialog behind it from role locators.
			await expect(page.locator("[data-slot=dialog-content]")).toBeVisible();

			// Without a conversion, Escape closes the list, then the dialog.
			await cdp.send("Input.insertText", { text: "-2" });
			await page.keyboard.press("Escape");
			await expect(listbox(page)).toBeHidden();
			await expect(dialog).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(dialog).toBeHidden();
		});
	});

	test("keeps the settings dialog and its text when Escape cancels a conversion", async ({
		page,
	}) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const prompt = dialog.getByLabel("System prompt");
		await prompt.fill("Answer in ");
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Input.imeSetComposition", {
			text: "nihongo",
			selectionStart: 7,
			selectionEnd: 7,
		});
		await expect(prompt).toHaveValue("Answer in nihongo");
		// Chrome reports the key as composing, Safari only by its key code.
		for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
			await prompt.dispatchEvent("keydown", {
				key: "Escape",
				code: "Escape",
				...init,
			});
			await animationsFinished(page.locator("body"));
			await expect(dialog).toBeVisible();
			await expect(prompt).toBeFocused();
			await expect(prompt).toHaveValue("Answer in nihongo");
		}

		await cdp.send("Input.insertText", { text: "Japanese" });
		await page.keyboard.press("Escape");
		await page
			.getByRole("dialog", { name: "Discard unsaved changes?" })
			.getByRole("button", { name: "Discard changes" })
			.click();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	});

	// The model list opened from the field in `scope` lies within the
	// viewport, is in front at its center and scrolls with the wheel.
	async function expectModelListUsable(page: Page, scope: Locator) {
		await modelField(scope).click();
		const list = listbox(page);
		await expect(list).toBeVisible();
		await expect(modelOptions(page).first()).toBeVisible();
		const popover = page.locator("[data-slot=popover-content]");
		await animationsFinished(popover);
		const viewport = page.viewportSize();
		if (viewport === null) throw new Error("No viewport");
		await expect
			.poll(async () => {
				const box = await popover.boundingBox();
				return (
					box !== null &&
					box.x >= 0 &&
					box.y >= 0 &&
					box.x + box.width <= viewport.width &&
					box.y + box.height <= viewport.height
				);
			})
			.toBe(true);
		expect(
			await list.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				const hit = document.elementFromPoint(
					rect.left + rect.width / 2,
					rect.top + rect.height / 2,
				);
				return hit !== null && element.contains(hit);
			}),
		).toBe(true);
		expect(await list.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(
			true,
		);
		await list.hover();
		await page.mouse.wheel(0, 200);
		await expect
			.poll(() => list.evaluate((element) => element.scrollTop))
			.toBeGreaterThan(0);
		await page.keyboard.press("Escape");
		await expect(list).toBeHidden();
	}

	// The dialogs with a settings editor: each opens the page it is on and
	// returns a function that opens the dialog.
	const settingsDialogs: {
		name: string;
		setUp: (
			page: Page,
			api: ApiClient,
			llm: FakeLlm,
		) => Promise<() => Promise<Locator>>;
	}[] = [
		{
			name: "the composer's settings",
			setUp: async (page, api, llm) => {
				await openConversation(page, api, llm);
				return () => openComposerSettings(page);
			},
		},
		{
			name: "Regenerate with changes",
			setUp: async (page, api, llm) => {
				await openConversation(page, api, llm);
				const reply = assistantMessages(page).first();
				return async () => {
					await chooseRegenerate(page, reply, "Regenerate with changes…");
					return page.getByRole("dialog", {
						name: "Regenerate with changes",
					});
				};
			},
		},
		{
			name: "the preset dialog",
			setUp: async (page) => {
				await page.goto("/settings/presets");
				return async () => {
					await page
						.getByRole("listitem", { name: "Fake" })
						.getByRole("button", { name: "Edit" })
						.click();
					return page.getByRole("dialog");
				};
			},
		},
	];

	const manyModels = (): string[] => [
		MODEL,
		...Array.from({ length: 40 }, (_, i) => `listed-model-${i}`),
	];

	for (const { name, setUp } of settingsDialogs) {
		test(`keeps the list usable in ${name}`, async ({ page, api, llm }) => {
			llm.models = manyModels();
			const open = await setUp(page, api, llm);
			const dialog = await open();
			await expectModelListUsable(page, dialog);
		});

		// Neither side of the field has room for the list's full height at
		// these heights, so the popover must shrink to the space it is given.
		test(`keeps the list within a low viewport in ${name}`, async ({
			page,
			api,
			llm,
		}) => {
			llm.models = manyModels();
			const open = await setUp(page, api, llm);
			for (const height of [420, 520, 560]) {
				await page.setViewportSize({ width: 1280, height });
				const dialog = await open();
				await expectModelListUsable(page, dialog);
				await page.keyboard.press("Escape");
				await expect(dialog).toBeHidden();
			}
		});
	}

	test.describe("with a model added by hand", () => {
		useServerConfig((llmURL) => {
			const config = e2eConfig(llmURL);
			return {
				...config,
				providers: {
					[PROVIDER]: {
						type: "openai-compatible",
						baseURL: llmURL,
						models: ["manual-model"],
					},
				},
			};
		});

		test("lists it with the error when the model list fails", async ({
			page,
			api,
			llm,
		}) => {
			llm.modelsError = { status: 503, message: "Listing is down" };
			await openConversation(page, api, llm);
			const dialog = await openComposerSettings(page);
			await expect(
				dialog.getByText(/^Could not list the models: /),
			).toBeVisible();
			await modelField(dialog).click();
			await expect(modelOptions(page)).toHaveText(["manual-model"]);
			await page.getByRole("option", { name: "manual-model" }).click();
			await expect(modelField(dialog)).toHaveText("manual-model");
		});
	});
});

// A menu opened again takes the first click outside it, once it is shown (it
// listens for outside clicks some milliseconds after it appears).
test("closes the preset menu with the first click outside each time", async ({
	page,
}) => {
	await page.goto("/");
	const button = composer(page).getByRole("button", {
		name: "Preset",
		exact: true,
	});
	await expect(button).toHaveText("Fake");
	const menu = page.getByRole("menu");
	const heading = await page
		.getByRole("heading", { name: "New chat", level: 1 })
		.boundingBox();
	if (heading === null) throw new Error("No heading box");
	for (let i = 0; i < 4; i++) {
		await button.click();
		await expect(menu).toBeVisible();
		await animationsFinished(menu);
		await page.mouse.click(heading.x + 5, heading.y + 5);
		await expect(menu).toBeHidden();
	}
});

const LONG_PRESET = "A preset with a rather long name for narrow composers";
const LONG_MODEL =
	"vendor/a-model-with-an-extremely-long-name-2026-12-01-preview";

function composerConfig(presetName: string, model = LONG_MODEL) {
	return (llmURL: string): Config => ({
		...e2eConfig(llmURL),
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: presetName,
				settings: { provider: PROVIDER, model },
			},
		],
	});
}

function overflows(locator: Locator): Promise<boolean> {
	return locator.evaluate((e) => e.scrollWidth > e.clientWidth);
}

// The composer's bottom row stays within its 360 px width, with the long
// model name shortened and the buttons inside.
async function expectNarrowComposerFits(page: Page) {
	await page.goto("/");
	const form = composer(page);
	const model = form.getByText(LONG_MODEL, { exact: true });
	await expect(
		form.getByRole("button", { name: "Preset", exact: true }),
	).toBeVisible();
	expect(await form.evaluate((e) => e.clientWidth)).toBeLessThanOrEqual(370);

	expect(await overflows(form)).toBe(false);
	expect(await overflows(form.locator(":scope > div").last())).toBe(false);
	expect(await overflows(page.locator("main"))).toBe(false);
	const formBox = await form.boundingBox();
	if (formBox === null) throw new Error("No composer box");
	for (const button of [
		form.getByRole("button", { name: "Preset", exact: true }),
		form.getByRole("button", { name: "Generation settings" }),
		form.getByRole("button", { name: "Send" }),
	]) {
		const box = await button.boundingBox();
		if (box === null) throw new Error("No button box");
		expect(box.x).toBeGreaterThanOrEqual(formBox.x);
		expect(box.x + box.width).toBeLessThanOrEqual(formBox.x + formBox.width);
	}
	// Shown with an ellipsis rather than in full.
	await expect(model).toBeVisible();
	expect(await overflows(model)).toBe(true);
}

test.describe("in a narrow composer", () => {
	// The page's padding leaves the composer 360 px (the sidebar is in a sheet
	// on a screen this narrow).
	test.use({ viewport: { width: 409, height: 800 } });

	test.describe("with a long model name", () => {
		useServerConfig(composerConfig("Short"));

		test("keeps the bottom row within the width and the preset name whole", async ({
			page,
		}) => {
			await expectNarrowComposerFits(page);
			const name = composer(page)
				.getByRole("button", { name: "Preset", exact: true })
				.getByText("Short", { exact: true });
			await expect(name).toBeVisible();
			expect(await overflows(name)).toBe(false);
		});
	});

	test.describe("with a long preset name too", () => {
		useServerConfig(composerConfig(LONG_PRESET));

		test("keeps the bottom row within the width and shortens the preset name", async ({
			page,
		}) => {
			await expectNarrowComposerFits(page);
			const name = composer(page)
				.getByRole("button", { name: "Preset", exact: true })
				.getByText(LONG_PRESET);
			await expect(name).toBeVisible();
			expect(await overflows(name)).toBe(true);
		});
	});
});

test.describe("in a wide composer with a long preset name", () => {
	test.use({ viewport: { width: 1280, height: 800 } });
	useServerConfig(composerConfig(LONG_PRESET, "fake-model"));

	test("shows the preset and model names whole", async ({ page }) => {
		await page.goto("/");
		const form = composer(page);
		const name = form
			.getByRole("button", { name: "Preset", exact: true })
			.getByText(LONG_PRESET);
		const model = form.getByText("fake-model", { exact: true });
		await expect(name).toBeVisible();
		await expect(model).toBeVisible();
		expect(await overflows(name)).toBe(false);
		expect(await overflows(model)).toBe(false);
		expect(await overflows(form)).toBe(false);
	});
});

test.describe("with a provider of a long name", () => {
	const name =
		"The research department's shared gateway to language models (Tokyo region)";
	useServerConfig((llmURL) => {
		const config = e2eConfig(llmURL);
		return {
			...config,
			providers: {
				[PROVIDER]: { type: "openai-compatible", baseURL: llmURL, name },
			},
		};
	});

	test("cuts the closed provider field off with an ellipsis", async ({
		page,
	}) => {
		await page.goto("/");
		const dialog = await openComposerSettings(page);
		const value = dialog
			.getByRole("combobox", { name: "Provider" })
			.getByText(name);
		await expect(value).toBeVisible();
		expect(await overflows(value)).toBe(true);
		// Text in a flex container gets no ellipsis.
		await expect(value).toHaveCSS("display", "block");
		await expect(value).toHaveCSS("text-overflow", "ellipsis");
	});
});
