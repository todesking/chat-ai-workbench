import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test, useServerConfig } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import { e2eConfig } from "../src/server.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	asideMessageBox,
	asidePane,
	assistantMessages,
	chooseModel,
	composer,
	messageBox,
	send,
	sendInAside,
	sidebar,
	userMessages,
} from "../src/ui.ts";

function heading(page: Page, name: string): Locator {
	return page.getByRole("heading", { level: 1, name, exact: true });
}

function asideComposer(page: Page): Locator {
	return asidePane(page)
		.locator("form")
		.filter({
			has: page.getByRole("textbox", { name: "Message", exact: true }),
		});
}

// A conversation titled "Asides" with "Question" and its reply, which has
// an aside per entry of `asides` (its quote and its first message), oldest
// first; the ids of the asides' replies are in the same order.
async function seedAsides(
	api: ApiClient,
	llm: FakeLlm,
	asides: { quote: string; text: string }[],
) {
	const conversation = await createConversation(api, { title: "Asides" });
	llm.reply("Main answer with a quoted part and another passage.");
	const posted = await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id);
	const asideReplyIds: string[] = [];
	for (const { quote, text } of asides) {
		llm.reply(`Answer to: ${text}`);
		const aside = await sendAside(
			api,
			conversation.id,
			postedMessage(posted, "assistant").id,
			quote,
			text,
		);
		asideReplyIds.push(postedMessage(aside, "assistant").id);
		await waitForConversation(api, conversation.id);
	}
	return { conversation, asideReplyIds };
}

async function openAside(
	page: Page,
	conversationId: string,
	asideId: string | undefined,
) {
	await page.goto(`/c/${conversationId}?aside=${asideId}`);
	await expect(asideAssistantMessages(page).last()).toHaveAttribute(
		"aria-busy",
		"false",
	);
	await animationsFinished(asidePane(page));
}

test.describe("the bottom row", () => {
	const LONG_PRESET = "Careful answers with a long preset name";
	const LONG_MODEL = "vendor/a-model-with-a-rather-long-name-2026-12-01";
	useServerConfig((llmURL) => {
		const config = e2eConfig(llmURL);
		return {
			...config,
			presets: config.presets.map((preset) => ({
				...preset,
				name: LONG_PRESET,
			})),
		};
	});

	// Checks that the controls of the composer's bottom row lie within
	// `form`, apart from each other and with their contents inside them, and
	// that each can be pointed at.
	async function expectBottomRowApart(form: Locator, controls: string[]) {
		const found = await form.evaluate((form) => {
			const formBox = form.getBoundingClientRect();
			const elements = [
				...form.querySelectorAll<HTMLElement>("button, p, span[title]"),
			].filter((e) => e.offsetParent !== null);
			const names = elements.map(
				(e) => e.ariaLabel ?? e.title.replace(/^.* \/ .*$/, "Model"),
			);
			const boxes = elements.map((e) => e.getBoundingClientRect());
			const problems: string[] = [];
			boxes.forEach((a, i) => {
				if (a.left < formBox.left || a.right > formBox.right) {
					problems.push(`${names[i]} is outside the composer`);
				}
				const element = elements[i];
				for (const child of element?.children ?? []) {
					// Not displayed at this width.
					if (child.getClientRects().length === 0) continue;
					const box = child.getBoundingClientRect();
					if (box.left < a.left - 0.5 || box.right > a.right + 0.5) {
						problems.push(`${names[i]} is too narrow for its contents`);
					}
				}
				const hit = document.elementFromPoint(
					a.left + a.width / 2,
					a.top + a.height / 2,
				);
				if (element === undefined || !element.contains(hit)) {
					problems.push(`${names[i]} is covered`);
				}
				boxes.slice(i + 1).forEach((b, j) => {
					if (
						a.left < b.right - 0.5 &&
						b.left < a.right - 0.5 &&
						a.top < b.bottom - 0.5 &&
						b.top < a.bottom - 0.5
					) {
						problems.push(`${names[i]} overlaps ${names[i + 1 + j]}`);
					}
				});
			});
			return { names, problems };
		});
		expect(found.names).toEqual(controls);
		expect(found.problems).toEqual([]);
	}

	const LLM_MODELS = ["fake-model", LONG_MODEL];
	const CONTROLS = ["Attach files", "Preset", "Model", "Generation settings"];
	const MODIFIED_CONTROLS = [
		"Attach files",
		"Preset",
		"View diff from the preset",
		"Model",
		"Generation settings",
		"Discard settings changes",
	];
	const HINT = "Cmd/Ctrl+Enter to send";

	// Types a message, so that the button can be pressed, and gives the
	// composer's settings unsent changes with the long model name.
	async function fillAndModify(page: Page, form: Locator): Promise<void> {
		await form.getByRole("textbox", { name: "Message" }).fill("Follow-up");
		await form.getByRole("button", { name: "Generation settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Generation settings" });
		await chooseModel(page, dialog, LONG_MODEL);
		await dialog.getByRole("button", { name: "Apply" }).click();
		await expect(dialog).toBeHidden();
		await expect(
			form.getByRole("button", { name: "View diff from the preset" }),
		).toBeVisible();
	}

	async function openSeededAside(page: Page, api: ApiClient, llm: FakeLlm) {
		llm.models = LLM_MODELS;
		const { conversation, asideReplyIds } = await seedAsides(api, llm, [
			{ quote: "quoted part", text: "Tell me more" },
		]);
		await openAside(page, conversation.id, asideReplyIds[0]);
		await asideMessageBox(page).fill("Follow-up");
	}

	test.describe("side by side", () => {
		// Leaves both composers barely wide enough for the hint.
		test.use({ viewport: { width: 1290, height: 800 } });

		test("keeps its controls apart on the main thread and in the aside", async ({
			page,
			api,
			llm,
		}) => {
			await openSeededAside(page, api, llm);
			await expectBottomRowApart(asideComposer(page), [
				...CONTROLS,
				HINT,
				"Send",
			]);
			for (const form of [asideComposer(page), composer(page)]) {
				await fillAndModify(page, form);
				await expectBottomRowApart(form, [...MODIFIED_CONTROLS, HINT, "Send"]);
			}

			const stream = llm.replyStream();
			await composer(page).getByRole("button", { name: "Send" }).click();
			await stream.send("Working on it");
			await expect(
				assistantMessages(page).getByText("Working on it"),
			).toBeVisible();
			// The changes were sent, so there are none to discard.
			await expectBottomRowApart(composer(page), [
				...MODIFIED_CONTROLS.filter((c) => c !== "Discard settings changes"),
				HINT,
				"Stop",
			]);
			await stream.finish();
		});
	});

	test.describe("on a narrow screen", () => {
		test.use({ viewport: { width: 409, height: 800 } });

		async function expectApartAtWidths(page: Page, form: Locator) {
			for (const width of [460, 409, 390, 360, 340, 320]) {
				await page.setViewportSize({ width, height: 800 });
				await test.step(`at ${width}px`, () =>
					expectBottomRowApart(form, [...MODIFIED_CONTROLS, "Send"]));
			}
		}

		test("keeps its controls apart on the main thread", async ({
			page,
			api,
			llm,
		}) => {
			llm.models = LLM_MODELS;
			const conversation = await createConversation(api, { title: "Narrow" });
			await page.goto(`/c/${conversation.id}`);
			await fillAndModify(page, composer(page));
			await expectApartAtWidths(page, composer(page));
		});

		test("keeps its controls apart in the aside's sheet", async ({
			page,
			api,
			llm,
		}) => {
			await openSeededAside(page, api, llm);
			await expectBottomRowApart(asideComposer(page), [...CONTROLS, "Send"]);
		});

		test("shows the aside's sheet over the whole width", async ({
			page,
			api,
			llm,
		}) => {
			await openSeededAside(page, api, llm);
			const box = await asidePane(page).boundingBox();
			expect(box).toMatchObject({ x: 0, width: 409 });
		});

		test("keeps its controls apart in the aside's sheet with changed settings", async ({
			page,
			api,
			llm,
		}) => {
			await openSeededAside(page, api, llm);
			await fillAndModify(page, asideComposer(page));
			await expectApartAtWidths(page, asideComposer(page));
		});
	});
});

test.describe("Escape while generating", () => {
	// Escape pressed to cancel the conversion of an IME.
	async function pressComposingEscape(box: Locator): Promise<void> {
		await box.dispatchEvent("keydown", {
			key: "Escape",
			code: "Escape",
			isComposing: true,
		});
	}

	for (const [first, second] of [
		["aside", "main"],
		["main", "aside"],
	] as const) {
		test(`stops only the reply of its own thread (${first} first)`, async ({
			page,
			api,
			llm,
		}) => {
			const { conversation, asideReplyIds } = await seedAsides(api, llm, [
				{ quote: "quoted part", text: "Tell me more" },
			]);
			await openAside(page, conversation.id, asideReplyIds[0]);
			const aborts: string[] = [];
			page.on("request", (request) => {
				if (request.url().endsWith("/abort")) aborts.push(request.url());
			});

			const mainStream = llm.replyStream();
			await send(page, "Main question");
			await mainStream.request;
			const asideStream = llm.replyStream();
			await sendInAside(page, "Aside question");
			await asideStream.request;
			const threads = {
				main: {
					box: messageBox(page),
					reply: assistantMessages(page).nth(1),
					stream: mainStream,
				},
				aside: {
					box: asideMessageBox(page),
					reply: asideAssistantMessages(page).nth(1),
					stream: asideStream,
				},
			};
			const stopped = threads[first];
			const running = threads[second];
			await stopped.stream.send("One,");
			await expect(stopped.reply.getByText("One,")).toBeVisible();

			await stopped.box.focus();
			await pressComposingEscape(stopped.box);
			await stopped.stream.send(" two,");
			await expect(stopped.reply.getByText("One, two,")).toBeVisible();
			await expect(stopped.reply).toHaveAttribute("aria-busy", "true");
			expect(aborts).toHaveLength(0);

			await page.keyboard.press("Escape");
			await expect(stopped.reply.getByText("Aborted")).toBeVisible();
			await expect(stopped.reply).toHaveAttribute("aria-busy", "false");
			await running.stream.send("Still here");
			await expect(running.reply.getByText("Still here")).toBeVisible();
			await expect(running.reply).toHaveAttribute("aria-busy", "true");
			expect(aborts).toHaveLength(1);

			await running.box.focus();
			await pressComposingEscape(running.box);
			await running.stream.send(", going on");
			await expect(
				running.reply.getByText("Still here, going on"),
			).toBeVisible();
			await expect(running.reply).toHaveAttribute("aria-busy", "true");
			await page.keyboard.press("Escape");
			await expect(running.reply.getByText("Aborted")).toBeVisible();
			expect(aborts).toHaveLength(2);
			// The aside is still open.
			await expect(asidePane(page)).toBeVisible();
		});
	}
});

test.describe("Escape that cancels an IME conversion", () => {
	// Has the browser itself make the events of a conversion cancelled with
	// Escape: the keydown comes while composing, the keyup after its end.
	async function cancelConversion(page: Page, box: Locator): Promise<void> {
		const before = await box.inputValue();
		await box.evaluate((element) => {
			element.addEventListener(
				"keydown",
				(event) => {
					if (!(event instanceof KeyboardEvent)) return;
					element.dataset.key = `${event.key}:${event.isComposing}`;
				},
				{ once: true },
			);
		});
		const cdp = await page.context().newCDPSession(page);
		const compose = (text: string) =>
			cdp.send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
		const escapeKey = { key: "Escape", code: "Escape" };
		await compose("にほん");
		await expect(box).toHaveValue(`${before}にほん`);
		await cdp.send("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			windowsVirtualKeyCode: 229,
			...escapeKey,
		});
		await compose("");
		await cdp.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			windowsVirtualKeyCode: 27,
			...escapeKey,
		});
		await expect(box).toHaveAttribute("data-key", "Escape:true");
		await expect(box).toHaveValue(before);
		await nextFrames(page);
	}

	test("keeps the focus in the text box", async ({ page, api }) => {
		const conversation = await createConversation(api, { title: "Trip" });
		await page.goto(`/c/${conversation.id}`);
		const box = messageBox(page);
		await box.fill("Go to ");
		await cancelConversion(page, box);
		await expect(box).toBeFocused();
		await page.keyboard.type("Kyoto");
		await expect(box).toHaveValue("Go to Kyoto");
	});

	test("keeps the focus in the text box while generating", async ({
		page,
		api,
		llm,
	}) => {
		const conversation = await createConversation(api, { title: "Trip" });
		await page.goto(`/c/${conversation.id}`);
		const stream = llm.replyStream();
		await send(page, "Where to?");
		await stream.send("One,");
		const reply = assistantMessages(page);
		await expect(reply.getByText("One,")).toBeVisible();

		const box = messageBox(page);
		await box.fill("Go to ");
		await cancelConversion(page, box);
		await expect(box).toBeFocused();
		await page.keyboard.type("Kyoto");
		await expect(box).toHaveValue("Go to Kyoto");
		await stream.send(" two");
		await expect(reply.getByText("One, two")).toBeVisible();
		await expect(reply).toHaveAttribute("aria-busy", "true");
		await stream.finish();
	});
});

test.describe("unsent text", () => {
	test("is kept on the home page until it is sent", async ({ page, api }) => {
		await createConversation(api, { title: "Other chat" });
		const box = messageBox(page);
		await page.goto("/");
		await box.fill("Half a question");
		await sidebar(page).getByRole("link", { name: "Other chat" }).click();
		await expect(heading(page, "Other chat")).toBeVisible();
		await expect(box).toHaveValue("");
		await page.getByRole("link", { name: "New chat" }).click();
		await expect(heading(page, "New chat")).toBeVisible();
		await expect(box).toHaveValue("Half a question");
		await page.reload();
		await expect(box).toHaveValue("Half a question");

		await composer(page).getByRole("button", { name: "Send" }).click();
		await expect(userMessages(page)).toContainText("Half a question");
		await expect(box).toHaveValue("");
		await page.getByRole("link", { name: "New chat" }).click();
		await expect(heading(page, "New chat")).toBeVisible();
		await expect(box).toHaveValue("");
		await page.reload();
		await expect(heading(page, "New chat")).toBeVisible();
		await expect(box).toHaveValue("");
	});

	test("is kept on the main thread and in the aside until it is sent", async ({
		page,
		api,
		llm,
	}) => {
		await createConversation(api, { title: "Other chat" });
		const { conversation, asideReplyIds } = await seedAsides(api, llm, [
			{ quote: "quoted part", text: "Tell me more" },
		]);
		const box = messageBox(page);
		const asideBox = asideMessageBox(page);
		const leaveAndComeBack = async () => {
			await sidebar(page).getByRole("link", { name: "Other chat" }).click();
			await expect(heading(page, "Other chat")).toBeVisible();
			await expect(box).toHaveValue("");
			await page.goBack();
			await expect(heading(page, "Asides")).toBeVisible();
			await expect(asidePane(page)).toBeVisible();
		};

		await openAside(page, conversation.id, asideReplyIds[0]);
		await box.fill("Main draft");
		await asideBox.fill("Aside draft");
		await leaveAndComeBack();
		await expect(box).toHaveValue("Main draft");
		await expect(asideBox).toHaveValue("Aside draft");
		await page.reload();
		await expect(box).toHaveValue("Main draft");
		await expect(asideBox).toHaveValue("Aside draft");

		// Sending one leaves the other.
		await asidePane(page).getByRole("button", { name: "Send" }).click();
		await expect(asideAssistantMessages(page)).toHaveCount(2);
		await expect(asideBox).toHaveValue("");
		await leaveAndComeBack();
		await expect(asideBox).toHaveValue("");
		await expect(box).toHaveValue("Main draft");
		await composer(page).getByRole("button", { name: "Send" }).click();
		await expect(assistantMessages(page)).toHaveCount(2);
		await expect(box).toHaveValue("");
		await leaveAndComeBack();
		await expect(box).toHaveValue("");
		await page.reload();
		await expect(asidePane(page)).toBeVisible();
		await expect(box).toHaveValue("");
		await expect(asideBox).toHaveValue("");
	});

	test("belongs to the aside shown in the pane", async ({ page, api, llm }) => {
		const { conversation, asideReplyIds } = await seedAsides(api, llm, [
			{ quote: "another passage", text: "What is this?" },
			{ quote: "quoted part", text: "Tell me more" },
			{ quote: "quoted part", text: "Tell me less" },
		]);
		const pane = asidePane(page);
		const box = asideMessageBox(page);
		await openAside(page, conversation.id, asideReplyIds[2]);
		await box.fill("About less");

		await pane.getByRole("button", { name: "Previous version" }).click();
		await expect(pane.getByText("Answer to: Tell me more")).toBeVisible();
		await expect(box).toHaveValue("");
		await box.fill("About more");
		await pane.getByRole("button", { name: "Next version" }).click();
		await expect(pane.getByText("Answer to: Tell me less")).toBeVisible();
		await expect(box).toHaveValue("About less");

		// Another aside opened from the reply is a new history entry.
		await assistantMessages(page)
			.getByRole("button", { name: "2 asides" })
			.click();
		await page.getByRole("menuitem", { name: /another passage/ }).click();
		await expect(pane.getByText("Answer to: What is this?")).toBeVisible();
		await expect(box).toHaveValue("");
		await page.goBack();
		await expect(pane.getByText("Answer to: Tell me less")).toBeVisible();
		await expect(box).toHaveValue("About less");
		await page.goForward();
		await expect(pane.getByText("Answer to: What is this?")).toBeVisible();
		await expect(box).toHaveValue("");
		await box.fill("About this");
		await page.goBack();
		await expect(box).toHaveValue("About less");
		await page.goForward();
		await expect(box).toHaveValue("About this");
	});
});

test.describe("pasting a URL", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	const SHARED = "https://x.com/someone/status/1234567890?s=46&t=AbCdEf";
	const CLEANED = "https://x.com/someone/status/1234567890";

	// Copies `text` and pastes it where the focus is with the keyboard.
	async function paste(page: Page, text: string): Promise<void> {
		await page.evaluate((text) => navigator.clipboard.writeText(text), text);
		await page.keyboard.press("ControlOrMeta+v");
	}

	function toast(page: Page): Locator {
		return page.getByText("Removed tracking parameters from the URL");
	}

	test("removes the tracking parameters of a URL alone", async ({ page }) => {
		await page.goto("/");
		const box = messageBox(page);
		await box.focus();
		const sentence = `See ${SHARED} for the details`;
		await paste(page, sentence);
		await expect(box).toHaveValue(sentence);
		await expect(toast(page)).toHaveCount(0);

		await box.fill("");
		await paste(page, SHARED);
		await expect(box).toHaveValue(CLEANED);
		await expect(toast(page)).toBeVisible();
		// The text box was changed as by typing: the caret is after the URL and
		// the text is kept.
		await page.keyboard.type(" please");
		await expect(box).toHaveValue(`${CLEANED} please`);
		await page.reload();
		await expect(box).toHaveValue(`${CLEANED} please`);
	});

	for (const [name, open] of [
		[
			"the composer",
			async (page: Page) => {
				await page.goto("/");
				return messageBox(page);
			},
		],
		[
			"the message editor",
			async (page: Page, api: ApiClient, llm: FakeLlm) => {
				const { conversation } = await seedAsides(api, llm, []);
				await page.goto(`/c/${conversation.id}`);
				await userMessages(page).getByRole("button", { name: "Edit" }).click();
				return page.getByRole("textbox", { name: "Edit message" });
			},
		],
	] as const) {
		test(`can be undone in ${name}`, async ({ page, api, llm }) => {
			const box = await open(page, api, llm);
			await box.fill("");
			await box.focus();
			await page.keyboard.type("Read this one: ");

			await paste(page, SHARED);
			await expect(box).toHaveValue(`Read this one: ${CLEANED}`);
			await page.keyboard.press("ControlOrMeta+z");
			await expect(box).toHaveValue("Read this one: ");
			// The text box takes further input where the paste was.
			await page.keyboard.type("no, ");
			await expect(box).toHaveValue("Read this one: no, ");

			// Selected text is replaced, and comes back.
			await page.keyboard.press("Shift+ArrowLeft");
			await page.keyboard.press("Shift+ArrowLeft");
			await page.keyboard.press("Shift+ArrowLeft");
			await page.keyboard.press("Shift+ArrowLeft");
			await paste(page, SHARED);
			await expect(box).toHaveValue(`Read this one: ${CLEANED}`);
			await page.keyboard.press("ControlOrMeta+z");
			await expect(box).toHaveValue("Read this one: no, ");
		});

		test(`can be undone from the toast in ${name}`, async ({
			page,
			api,
			llm,
		}) => {
			const box = await open(page, api, llm);
			await box.fill("Read this one: ");
			await box.press("End");
			await paste(page, SHARED);
			await page.keyboard.type(" and tell me");
			await expect(box).toHaveValue(`Read this one: ${CLEANED} and tell me`);
			await page.getByRole("button", { name: "Undo" }).click();
			await expect(box).toHaveValue(`Read this one: ${SHARED} and tell me`);
		});
	}
});
