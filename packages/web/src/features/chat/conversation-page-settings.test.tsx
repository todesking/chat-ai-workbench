import type { GenerationSettings } from "@caw/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../api/queries.ts";
import {
	conversation,
	generation,
	llmCall,
	message,
} from "../../test-fixtures.ts";
import {
	type ApiRoute,
	appEvents,
	chooseModel,
	deferred,
	expectNameInTooltip,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const messages = [
	message.user("u1", { text: "Question" }),
	message.reply("a1", {
		parentId: "u1",
		text: "Reply a1",
		generation: { model: "model-a1" },
	}),
	message.user("u2", { parentId: "a1", text: "Follow-up" }),
	message.reply("a2", {
		parentId: "u2",
		text: "Reply a2",
		generation: { model: "model-a2" },
	}),
	message.reply("a2b", {
		parentId: "u2",
		text: "Reply a2b",
		generation: { model: "model-a2b" },
	}),
];

const detail = conversation.detail("c1", { activeLeafId: "a2", messages });

const presetSettings = {
	provider: "p",
	model: "model-a2",
	params: { temperature: 0.5 },
};

const a2Settings: GenerationSettings = { ...presetSettings, presetId: "p1" };
const a2bSettings: GenerationSettings = {
	...presetSettings,
	model: "model-a2b",
	presetId: "p1",
};

const effective: Record<string, GenerationSettings> = {
	a2: a2Settings,
	a2b: a2bSettings,
};

function routes(): ApiRoute[] {
	return [
		["GET", /^\/api\/conversations\/c1$/, () => detail],
		[
			"GET",
			/^\/api\/conversations\/c1\/effective-settings$/,
			({ url }) => {
				const parentId = url.searchParams.get("parentId") ?? "";
				const settings = effective[parentId];
				if (settings === undefined) throw new Error(`unexpected ${parentId}`);
				return {
					settings,
					source: { type: "generation", generationId: "g", messageId: "m" },
				};
			},
		],
		[
			"GET",
			/^\/api\/presets$/,
			() => [
				{ id: "p1", name: "Preset One", settings: presetSettings },
				{
					id: "p2",
					name: "Preset Two",
					settings: { provider: "p", model: "model-p2" },
				},
			],
		],
		[
			"GET",
			/^\/api\/providers$/,
			() => [{ id: "p", name: null, type: "openai" }],
		],
		[
			"GET",
			/^\/api\/providers\/p\/models$/,
			() => ({ models: [{ id: "model-a2", manual: false }] }),
		],
		[
			"GET",
			/^\/api\/generations\/g-a2$/,
			() =>
				generation.snapshot("g-a2", {
					settings: a2Settings,
					inputMessageIds: ["u1", "a1", "u2"],
					messageId: "a2",
					usage: { totalTokens: 12 },
					output: null,
					llmCalls: [llmCall()],
				}),
		],
		[
			"GET",
			/^\/api\/generations\/g-a2\/calls\/0\/raw$/,
			() => ({
				generationId: "g-a2",
				call: 0,
				requestBody: '{"model":"model-a2","extra":true}',
				attempts: [
					{
						startedAt: 1,
						responseChunks: [
							{ t: 5, data: "data: one\n\n" },
							{ t: 9, data: "data: two\n\n" },
						],
					},
				],
			}),
		],
		[
			"POST",
			/^\/api\/conversations\/c1\/messages$/,
			({ body }) => {
				const parentId =
					typeof body === "object" && body !== null && "message" in body
						? "u3"
						: "u2";
				return {
					messages: [
						...(parentId === "u3"
							? [message.user("u3", { parentId: "a2", text: "Next" })]
							: []),
						message.reply("a3", {
							parentId,
							generation: { model: "model-a2", status: "running" },
						}),
					],
					generation: { id: "g-a3", messageId: "a3" },
				};
			},
		],
	];
}

const FIX_FIELDS = "Fix the highlighted fields first.";

async function composer() {
	const textbox = await screen.findByRole("textbox", { name: "Message" });
	const form = textbox.closest("form");
	if (form === null) throw new Error("no composer");
	return within(form);
}

async function clickActionOf(text: string, name: string) {
	const article = (await screen.findByText(text)).closest("article");
	if (article === null) throw new Error("no article");
	await userEvent.click(within(article).getByRole("button", { name }));
}

async function chooseRegenerate(text: string, name: string) {
	await clickActionOf(text, "Regenerate");
	await userEvent.click(await screen.findByRole("menuitem", { name }));
}

function posts(api: ReturnType<typeof mockApi>) {
	return api.requests.filter((r) => r.method === "POST").map((r) => r.body);
}

// The requests for generation settings, other than the composer's for the
// new reply.
function settingsRequests(api: ReturnType<typeof mockApi>) {
	return api.requests
		.filter(
			(r) =>
				r.path.startsWith("/api/generations/") ||
				(r.path.endsWith("/effective-settings") &&
					r.url.searchParams.get("parentId") !== "a3"),
		)
		.map((r) => r.path);
}

// Radix Select opens on pointer down and picks the item on pointer up.
async function chooseOption(trigger: HTMLElement, name: string) {
	await userEvent.click(trigger);
	await userEvent.click(await screen.findByRole("option", { name }));
}

async function openComposerSettings() {
	const button = await (await composer()).findByRole("button", {
		name: "Generation settings",
	});
	expect(button).toHaveTextContent("");
	await userEvent.click(button);
	return within(await screen.findByRole("dialog"));
}

async function send(text: string) {
	await userEvent.type(
		screen.getByRole("textbox", { name: "Message" }),
		`${text}{Meta>}{Enter}{/Meta}`,
	);
}

describe("generation settings in a conversation", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows the preset and model of the next generation", async () => {
		mockApi(routes());
		await renderApp("/c/c1");
		expect(await (await composer()).findByText("model-a2")).toBeInTheDocument();
		expect(
			await (await composer()).findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Preset One");
		expect((await composer()).queryByText("(modified)")).toBeNull();
	});

	it("follows the branch shown", async () => {
		mockApi(routes());
		await renderApp("/c/c1?m=a2b");
		expect(
			await (await composer()).findByText("model-a2b"),
		).toBeInTheDocument();
		expect(
			await (await composer()).findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Preset One(modified)");
	});

	// The default preset behind the settings, changed in another tab.
	function changingPreset() {
		const preset = { model: "model-a2" };
		const route: ApiRoute = [
			"GET",
			/^\/api\/conversations\/c1\/effective-settings$/,
			() => ({
				settings: { ...a2Settings, model: preset.model },
				source: { type: "default-preset", presetId: "p1" },
			}),
		];
		const change = () => {
			preset.model = "model-new";
			appEvents().onEvent({ type: "config" });
		};
		return { route, change };
	}

	it("follows a change of the preset and keeps the unsent changes", async () => {
		const { route, change } = changingPreset();
		const api = mockApi([...routes(), route]);
		await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		await userEvent.type(await dialog.findByLabelText("Top K"), "40");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		change();

		const bar = await composer();
		expect(await bar.findByText("model-new")).toBeInTheDocument();
		await expectNameInTooltip(
			bar.getByRole("button", { name: "Discard settings changes" }),
			"Discard settings changes",
		);
		await send("Next");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toMatchObject({
			generate: { patch: { params: { topK: 40 } } },
		});
		expect(posts(api)[0]).not.toHaveProperty("generate.patch.model");
	});

	it("applies only the edits made in an editor opened before the change", async () => {
		const { route, change } = changingPreset();
		mockApi([...routes(), route]);
		const { queryClient } = await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		await userEvent.type(await dialog.findByLabelText("Top K"), "40");

		change();
		await waitFor(() =>
			expect(
				queryClient.getQueryData(queryKeys.effectiveSettings("c1", "a2")),
			).toMatchObject({ settings: { model: "model-new" } }),
		);
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		expect(
			await (await composer()).findByText("model-new"),
		).toBeInTheDocument();
	});

	// Opens the editor, then has another tab switch the shown branch to a2b.
	async function switchBranchUnderEditor() {
		let activeLeafId = "a2";
		const api = mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/conversations\/c1$/,
				() => ({ ...detail, activeLeafId }),
			],
		]);
		await renderApp("/c/c1");
		await openComposerSettings();
		activeLeafId = "a2b";
		appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
		return { api, dialog: await dialogShowing("model-a2b") };
	}

	// The editor once it shows the model, after loading another position.
	async function dialogShowing(model: string) {
		await waitFor(() =>
			expect(
				within(screen.getByRole("dialog")).getByLabelText("Model"),
			).toHaveTextContent(model),
		);
		return within(screen.getByRole("dialog"));
	}

	it("takes a model chosen after the position changed under the editor", async () => {
		const { api, dialog } = await switchBranchUnderEditor();
		await chooseModel(dialog.getByLabelText("Model"), "model-a2");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		await send("Next");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toMatchObject({
			generate: { patch: { model: "model-a2" } },
		});
	});

	it("changes nothing when applied untouched after the position changed", async () => {
		const { api, dialog } = await switchBranchUnderEditor();
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		expect(
			(await composer()).queryByRole("button", {
				name: "Discard settings changes",
			}),
		).toBeNull();
		await send("Next");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toHaveProperty("generate", {});
	});

	it("takes a model chosen in an editor opened while posting", async () => {
		const response = deferred();
		mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/conversations\/c1\/effective-settings$/,
				({ url }) => ({
					settings:
						url.searchParams.get("parentId") === "a3"
							? { ...a2Settings, model: "model-x" }
							: a2Settings,
					source: { type: "generation", generationId: "g", messageId: "m" },
				}),
			],
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				async () => {
					await response.promise;
					return {
						messages: [
							message.user("u3", { parentId: "a2", text: "Next" }),
							message.reply("a3", {
								parentId: "u3",
								generation: { model: "model-a2", status: "running" },
							}),
						],
						generation: { id: "g-a3", messageId: "a3" },
					};
				},
			],
		]);
		await renderApp("/c/c1");
		const first = await openComposerSettings();
		await chooseModel(await first.findByLabelText("Model"), "model-x");
		await userEvent.click(first.getByRole("button", { name: "Apply" }));
		await send("Next");
		await openComposerSettings();
		const shown = screen.getByRole("dialog");

		response.resolve();
		await waitFor(() => expect(shown).not.toBeInTheDocument());
		const dialog = await dialogShowing("model-x");
		await chooseModel(dialog.getByLabelText("Model"), "model-a2");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		expect(await (await composer()).findByText("model-a2")).toBeInTheDocument();
		expect(
			(await composer()).getByRole("button", {
				name: "Discard settings changes",
			}),
		).toBeInTheDocument();
	});

	it("sends nothing when the settings are applied unchanged", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		expect(await dialog.findByLabelText("Model")).toHaveTextContent("model-a2");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(
			(await composer()).queryByRole("button", {
				name: "Discard settings changes",
			}),
		).toBeNull();

		await send("Next");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({
			parentId: "a2",
			message: { role: "user", content: [{ type: "text", text: "Next" }] },
			generate: {},
		});
	});

	it("sends the changes with the next message and then clears them", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		await userEvent.clear(await dialog.findByLabelText("Temperature"));
		await userEvent.type(dialog.getByLabelText("Top K"), "40");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		expect(
			await (await composer()).findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Preset One(modified)");
		expect(
			(await composer()).getByRole("button", {
				name: "Discard settings changes",
			}),
		).toBeInTheDocument();

		await send("Next");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({
			parentId: "a2",
			message: { role: "user", content: [{ type: "text", text: "Next" }] },
			generate: { patch: { params: { temperature: null, topK: 40 } } },
		});
		const bar = await composer();
		await waitFor(() =>
			expect(
				bar.queryByRole("button", { name: "Discard settings changes" }),
			).toBeNull(),
		);
	});

	it("does not send the typed message when the settings are applied", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await userEvent.type(textbox, "draft");
		const dialog = await openComposerSettings();
		await userEvent.type(await dialog.findByLabelText("Top K"), "40");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		expect(
			(await composer()).getByRole("button", {
				name: "Discard settings changes",
			}),
		).toBeInTheDocument();
		expect(posts(api)).toHaveLength(0);
		expect(textbox).toHaveValue("draft");
	});

	it("takes a preset chosen in the editor as is", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		await chooseOption(dialog.getByLabelText("Preset"), "Preset Two");
		expect(dialog.getByLabelText("Model")).toHaveTextContent("model-p2");
		expect(dialog.getByLabelText("Temperature")).toHaveValue("");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));

		const bar = await composer();
		expect(bar.getByRole("button", { name: "Preset" })).toHaveTextContent(
			/^Preset Two$/,
		);
		await send("Next");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toMatchObject({
			generate: {
				patch: { model: "model-p2", presetId: "p2", params: null },
			},
		});
	});

	it("discards unsent changes", async () => {
		mockApi(routes());
		await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		await chooseModel(await dialog.findByLabelText("Model"), "custom-model");
		await userEvent.click(dialog.getByRole("button", { name: "Apply" }));
		expect(
			await (await composer()).findByText("custom-model"),
		).toBeInTheDocument();
		await userEvent.click(
			(await composer()).getByRole("button", {
				name: "Discard settings changes",
			}),
		);
		expect((await composer()).getByText("model-a2")).toBeInTheDocument();
	});

	it("cannot apply invalid JSON", async () => {
		mockApi(routes());
		await renderApp("/c/c1");
		const dialog = await openComposerSettings();
		await userEvent.click(await dialog.findByLabelText("Extra body"));
		await userEvent.paste('{"stream": ');
		const expectErrors = () => {
			expect(dialog.getByText(/^Invalid JSON/)).toBeInTheDocument();
			expect(dialog.getByLabelText("Extra body")).toBeInvalid();
			expect(dialog.getByText(FIX_FIELDS)).toBeInTheDocument();
		};
		expectErrors();
		const apply = dialog.getByRole("button", { name: "Apply" });
		await userEvent.click(apply);
		expectErrors();
		expect(apply).toBeEnabled();

		await userEvent.click(dialog.getByLabelText("Extra body"));
		await userEvent.paste("false}");
		expect(dialog.queryByText(FIX_FIELDS)).toBeNull();
		await userEvent.click(apply);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	describe("without a model", () => {
		const twoProviders: ApiRoute[] = [
			...routes(),
			[
				"GET",
				/^\/api\/providers$/,
				() => [
					{ id: "p", name: null, type: "openai" },
					{ id: "q", name: null, type: "openai" },
				],
			],
			["GET", /^\/api\/providers\/q\/models$/, () => ({ models: [] })],
		];

		it.each([
			{
				where: "the composer",
				open: openComposerSettings,
				submit: "Apply",
			},
			{
				where: "Regenerate with changes",
				open: async () => {
					await chooseRegenerate("Reply a2", "Regenerate with changes…");
					return within(await screen.findByRole("dialog"));
				},
				submit: "Regenerate",
			},
		])(
			"asks for one in $where only once submitting is tried",
			async ({ open, submit }) => {
				const api = mockApi(twoProviders);
				await renderApp("/c/c1");
				const dialog = await open();
				const model = await dialog.findByLabelText("Model");
				await chooseOption(dialog.getByLabelText("Provider"), "q");
				expect(model).not.toHaveTextContent("model-a2");
				const expectNoErrors = () => {
					expect(model).not.toHaveAttribute("aria-invalid");
					expect(dialog.queryByText("Required")).toBeNull();
					expect(dialog.queryByText(FIX_FIELDS)).toBeNull();
				};
				expectNoErrors();
				const button = dialog.getByRole("button", { name: submit });
				expect(button).toBeEnabled();

				await userEvent.click(button);
				expect(model).toHaveAccessibleDescription("Required");
				expect(dialog.getByText(FIX_FIELDS)).toBeInTheDocument();
				expect(button).toBeEnabled();
				expect(posts(api)).toEqual([]);

				await chooseModel(model, "other");
				expectNoErrors();
				await userEvent.click(button);
				await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
				if (submit === "Apply") await send("Next");
				await waitFor(() => expect(posts(api)).toHaveLength(1));
				expect(posts(api)[0]).toMatchObject({
					generate: { patch: { provider: "q", model: "other" } },
				});
			},
		);
	});

	it("regenerates from the reply's generation without loading settings", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await (await composer()).findByText("model-a2");
		api.requests.length = 0;
		await chooseRegenerate("Reply a2", "Regenerate");
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: { base: { type: "generation", generationId: "g-a2" } },
		});
		expect(await screen.findByText("3/3")).toBeInTheDocument();
		expect(settingsRequests(api)).toEqual([]);
	});

	it("regenerates with changes relative to the reply's settings", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await (await composer()).findByText("model-a2");
		api.requests.length = 0;
		await chooseRegenerate("Reply a2", "Regenerate with changes…");
		const dialog = within(await screen.findByRole("dialog"));
		expect(await dialog.findByLabelText("Model")).toHaveTextContent("model-a2");
		expect(dialog.getByLabelText("System prompt")).toHaveValue("");
		expect(dialog.getByLabelText("Temperature")).toHaveValue("0.5");
		await userEvent.type(dialog.getByLabelText("System prompt"), "New");
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));

		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: {
				base: { type: "generation", generationId: "g-a2" },
				patch: { system: "New" },
			},
		});
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(await screen.findByText("3/3")).toBeInTheDocument();
		expect(settingsRequests(api)).toEqual(["/api/generations/g-a2"]);
	});

	it("regenerates with the settings left unchanged in the editor", async () => {
		const api = mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/generations\/g-a2$/,
				() => ({
					// Null members cannot be written as changes.
					settings: { ...a2Settings, extraBody: { stream: null } },
				}),
			],
		]);
		await renderApp("/c/c1");
		await chooseRegenerate("Reply a2", "Regenerate with changes…");
		const dialog = within(await screen.findByRole("dialog"));
		await dialog.findByLabelText("Model");
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: { base: { type: "generation", generationId: "g-a2" } },
		});
	});

	it("keeps the editor when the settings cannot be fetched again, and closes it once regenerated", async () => {
		const held = deferred();
		let failing = false;
		const api = mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/generations\/g-a2$/,
				() =>
					failing
						? new Reply(404, {
								error: { code: "not_found", message: "Generation not found" },
							})
						: generation.snapshot("g-a2", { settings: a2Settings }),
			],
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				async () => {
					await held.promise;
					return {
						messages: [message.reply("a3", { parentId: "u2" })],
						generation: { id: "g-a3", messageId: "a3" },
					};
				},
			],
		]);
		const { queryClient } = await renderApp("/c/c1");
		await chooseRegenerate("Reply a2", "Regenerate with changes…");
		const dialog = within(await screen.findByRole("dialog"));
		const prompt = await dialog.findByLabelText("System prompt");
		await userEvent.type(prompt, "New");
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));
		await waitFor(() => expect(posts(api)).toHaveLength(1));

		failing = true;
		appEvents().onEvent({
			type: "generation",
			id: "g-a2",
			conversationId: "c1",
		});
		await waitFor(() =>
			expect(
				queryClient.getQueryState(queryKeys.generation("g-a2"))?.status,
			).toBe("error"),
		);
		expect(prompt).toBeInTheDocument();
		expect(prompt).toHaveValue("New");

		held.resolve();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("shows why the reply's settings cannot be loaded", async () => {
		const api = mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/generations\/g-a2$/,
				() =>
					new Reply(404, {
						error: { code: "not_found", message: "Generation not found" },
					}),
			],
		]);
		await renderApp("/c/c1");
		await chooseRegenerate("Reply a2", "Regenerate with changes…");
		expect(
			await screen.findByText(
				"Could not load the settings: Generation not found",
			),
		).toBeInTheDocument();
		expect(posts(api)).toHaveLength(0);
	});

	it("regenerates with a preset chosen in the editor", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await chooseRegenerate("Reply a2", "Regenerate with changes…");
		const dialog = within(await screen.findByRole("dialog"));
		await chooseOption(await dialog.findByLabelText("Preset"), "Preset Two");
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: {
				base: { type: "generation", generationId: "g-a2" },
				patch: { model: "model-p2", presetId: "p2", params: null },
			},
		});
	});

	it("opens the generation details with a link to the page", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await clickActionOf("Reply a2", "Generation details");
		const sheet = within(await screen.findByRole("dialog"));
		expect(sheet.getByRole("link", { name: "Open in page" })).toHaveAttribute(
			"href",
			"/generations/g-a2",
		);
		expect(
			sheet.queryByRole("button", { name: "Back to the list" }),
		).toBeNull();
		const usage = await sheet.findByRole("region", { name: "Usage" });
		expect(usage).toHaveTextContent("Total tokens12");
		expect(sheet.getByRole("link", { name: "Open message" })).toHaveAttribute(
			"href",
			"/c/c1?m=a2",
		);
		const rawRequested = () =>
			api.requests.some((r) => r.path === "/api/generations/g-a2/calls/0/raw");
		expect(rawRequested()).toBe(false);

		await userEvent.click(sheet.getByRole("tab", { name: "Steps" }));
		await userEvent.click(sheet.getByRole("tab", { name: "Raw data" }));
		const body = await sheet.findByRole("region", { name: "Request body" });
		expect(body.textContent).toBe(
			JSON.stringify({ model: "model-a2", extra: true }, null, 2),
		);
		expect(rawRequested()).toBe(true);
		expect(sheet.queryByRole("button", { name: "List" })).toBeNull();
		expect(sheet.getByText("#2 · 9 ms")).toBeInTheDocument();
		expect(sheet.getByRole("region", { name: "Chunk 1" }).textContent).toBe(
			"data: one\n\n",
		);
	});
});
