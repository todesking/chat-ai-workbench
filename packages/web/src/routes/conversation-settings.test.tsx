import type { GenerationSettings } from "@caw/core/settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationDetail, Message } from "../lib/api-types.ts";
import {
	type ApiRoute,
	chooseModel,
	mockApi,
	Reply,
	renderApp,
} from "../test-utils.tsx";

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

function user(id: string, parentId: string | null, text: string): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "user",
		content: [{ type: "text", text }],
		status: "complete",
		generationId: null,
		createdAt: 1,
		aside: null,
		generation: null,
	};
}

function assistant(id: string, parentId: string, model: string): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "assistant",
		content: [{ type: "text", text: `Reply ${id}` }],
		status: "complete",
		generationId: `g-${id}`,
		createdAt: 2,
		aside: null,
		generation: {
			id: `g-${id}`,
			provider: "p",
			model,
			status: "complete",
			usage: null,
			finishReason: "stop",
			error: null,
		},
	};
}

function streamingReply(id: string, parentId: string): Message {
	return {
		...assistant(id, parentId, "model-a2"),
		content: [],
		status: "streaming",
	};
}

const messages = [
	user("u1", null, "Question"),
	assistant("a1", "u1", "model-a1"),
	user("u2", "a1", "Follow-up"),
	assistant("a2", "u2", "model-a2"),
	assistant("a2b", "u2", "model-a2b"),
];

const detail: ConversationDetail = {
	id: "c1",
	title: "Chat",
	createdAt: 1,
	updatedAt: 1,
	deletedAt: null,
	activeLeafId: "a2",
	defaultSettings: null,
	messages,
};

const presetSettings = {
	provider: "p",
	model: "model-a2",
	params: { temperature: 0.5 },
};

// What a1 was generated with, i.e. the effective settings under u2.
const a1Settings: GenerationSettings = {
	provider: "p",
	model: "model-a1",
	presetId: "p1",
	system: "Old",
};
const a2Settings: GenerationSettings = { ...presetSettings, presetId: "p1" };
const a2bSettings: GenerationSettings = {
	...presetSettings,
	model: "model-a2b",
	presetId: "p1",
};

const effective: Record<string, GenerationSettings> = {
	u2: a1Settings,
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
		["GET", /^\/api\/providers$/, () => [{ name: "p", type: "openai" }]],
		[
			"GET",
			/^\/api\/providers\/p\/models$/,
			() => ({ models: [{ id: "model-a2", manual: false }] }),
		],
		[
			"GET",
			/^\/api\/generations\/g-a2$/,
			() => ({
				id: "g-a2",
				conversationId: "c1",
				purpose: "reply",
				presetId: "p1",
				provider: "p",
				model: "model-a2",
				settings: a2Settings,
				providerSnapshot: { type: "openai" },
				inputMessageIds: ["u1", "a1", "u2"],
				status: "complete",
				usage: { totalTokens: 12 },
				finishReason: "stop",
				error: null,
				attempts: [{ startedAt: 1, finishedAt: 2, status: 200 }],
				startedAt: 1,
				finishedAt: 2,
				messageId: "a2",
				output: null,
				steps: null,
			}),
		],
		[
			"GET",
			/^\/api\/generations\/g-a2\/raw$/,
			() => ({
				generationId: "g-a2",
				requestBody: '{"model":"model-a2","extra":true}',
				responseChunks: [
					{ t: 5, data: "data: one\n\n" },
					{ t: 9, data: "data: two\n\n" },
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
						...(parentId === "u3" ? [user("u3", "a2", "Next")] : []),
						streamingReply("a3", parentId),
					],
					generation: { id: "g-a3", assistantMessageId: "a3" },
				};
			},
		],
	];
}

async function composer() {
	const textbox = await screen.findByRole("textbox", { name: "Message" });
	const form = textbox.closest("form");
	if (form === null) throw new Error("no composer");
	return within(form);
}

async function openMenuOf(text: string) {
	const article = (await screen.findByText(text)).closest("article");
	if (article === null) throw new Error("no article");
	await userEvent.click(
		within(article).getByRole("button", { name: "Message actions" }),
	);
}

function posts(api: ReturnType<typeof mockApi>) {
	return api.requests.filter((r) => r.method === "POST").map((r) => r.body);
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
			generate: { settings: { params: { temperature: null, topK: 40 } } },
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
				settings: { model: "model-p2", presetId: "p2", params: null },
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
		expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled();
		expect(dialog.getByText(/^Invalid JSON/)).toBeInTheDocument();
		expect(dialog.getByLabelText("Extra body")).toHaveAttribute(
			"aria-invalid",
			"true",
		);

		await userEvent.paste("false}");
		expect(dialog.getByRole("button", { name: "Apply" })).toBeEnabled();
	});

	it("regenerates with the reply's own settings", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate" }),
		);
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		// a2 used model-a2 while the base under u2 (a1's settings) uses
		// model-a1, so the patch turns the base into a2's settings.
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: {
				settings: {
					model: "model-a2",
					system: null,
					params: { temperature: 0.5 },
				},
			},
		});
		expect(await screen.findByText("3/3")).toBeInTheDocument();
	});

	it("regenerates without changes when the reply used the effective settings", async () => {
		const api = mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/conversations\/c1\/effective-settings$/,
				() => ({
					settings: a2Settings,
					source: { type: "generation", generationId: "g", messageId: "m" },
				}),
			],
		]);
		await renderApp("/c/c1");
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate" }),
		);
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(posts(api)[0]).toEqual({ parentId: "u2", generate: {} });
	});

	it("does not regenerate when the reply's settings cannot be loaded", async () => {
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
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate" }),
		);
		expect(await screen.findByText("Generation not found")).toBeInTheDocument();
		expect(posts(api)).toHaveLength(0);
	});

	it("does not regenerate when the settings cannot be sent as changes", async () => {
		const api = mockApi([
			...routes(),
			[
				"GET",
				/^\/api\/generations\/g-a2$/,
				() => ({
					id: "g-a2",
					conversationId: "c1",
					purpose: "reply",
					presetId: "p1",
					provider: "p",
					model: "model-a2",
					settings: { ...a2Settings, extraBody: { stream: null } },
					providerSnapshot: { type: "openai" },
					inputMessageIds: ["u1", "a1", "u2"],
					status: "complete",
					usage: null,
					finishReason: "stop",
					error: null,
					attempts: [],
					startedAt: 1,
					finishedAt: 2,
					messageId: "a2",
				}),
			],
		]);
		await renderApp("/c/c1");
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate" }),
		);
		expect(
			await screen.findByText(/^Cannot regenerate with the same settings/),
		).toBeInTheDocument();
		expect(posts(api)).toHaveLength(0);
	});

	it("regenerates with changes relative to the parent's effective settings", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate with changes" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		// Starts from the reply's own snapshot, not from the parent's settings.
		expect(await dialog.findByLabelText("Model")).toHaveTextContent("model-a2");
		expect(dialog.getByLabelText("System prompt")).toHaveValue("");
		expect(dialog.getByLabelText("Temperature")).toHaveValue("0.5");
		await userEvent.type(dialog.getByLabelText("System prompt"), "New");
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));

		await waitFor(() => expect(posts(api)).toHaveLength(1));
		expect(
			api.requests.some(
				(r) =>
					r.path === "/api/conversations/c1/effective-settings" &&
					r.url.searchParams.get("parentId") === "u2",
			),
		).toBe(true);
		// The patch turns a1's settings (the base under u2) into the edited ones.
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: {
				settings: {
					model: "model-a2",
					system: "New",
					params: { temperature: 0.5 },
				},
			},
		});
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(await screen.findByText("3/3")).toBeInTheDocument();
	});

	it("regenerates with a preset chosen in the editor", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate with changes" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		await chooseOption(await dialog.findByLabelText("Preset"), "Preset Two");
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));
		await waitFor(() => expect(posts(api)).toHaveLength(1));
		// From a1's settings (the base under u2) to exactly the preset.
		expect(posts(api)[0]).toEqual({
			parentId: "u2",
			generate: {
				settings: { model: "model-p2", presetId: "p2", system: null },
			},
		});
	});

	it("opens the generation details with a link to the page", async () => {
		const api = mockApi(routes());
		await renderApp("/c/c1");
		await openMenuOf("Reply a2");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Generation details" }),
		);
		const sheet = within(await screen.findByRole("dialog"));
		expect(sheet.getByRole("link", { name: "Open in page" })).toHaveAttribute(
			"href",
			"/generations/g-a2",
		);
		const usage = await sheet.findByRole("region", { name: "Usage" });
		expect(usage).toHaveTextContent("Total tokens12");
		expect(sheet.getByRole("link", { name: "Open message" })).toHaveAttribute(
			"href",
			"/c/c1?m=a2",
		);
		const rawRequested = () =>
			api.requests.some((r) => r.path === "/api/generations/g-a2/raw");
		expect(rawRequested()).toBe(false);

		await userEvent.click(sheet.getByRole("tab", { name: "Raw data" }));
		const body = await sheet.findByRole("region", { name: "Request body" });
		expect(body.textContent).toBe(
			JSON.stringify({ model: "model-a2", extra: true }, null, 2),
		);
		expect(rawRequested()).toBe(true);
		expect(sheet.getByRole("region", { name: "Response" }).textContent).toBe(
			"data: one\n\ndata: two\n\n",
		);
		await userEvent.click(sheet.getByRole("button", { name: "List" }));
		expect(sheet.getByText("#2 · 9 ms")).toBeInTheDocument();
		expect(sheet.getByRole("region", { name: "Chunk 1" }).textContent).toBe(
			"data: one\n\n",
		);
	});
});
