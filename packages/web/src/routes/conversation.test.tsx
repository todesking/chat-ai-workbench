import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDetail, Message } from "../lib/api-types.ts";
import type { GenerationEvent } from "../lib/generation-events.ts";
import type { GenerationStreamHandlers } from "../lib/generation-stream.ts";
import { type ApiRoute, mockApi, Reply, renderApp } from "../test-utils.tsx";

const streams = vi.hoisted(() => ({
	handlers: new Map<string, GenerationStreamHandlers>(),
	closed: [] as string[],
}));

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: (id: string, handlers: GenerationStreamHandlers) => {
		streams.handlers.set(id, handlers);
		return () => streams.closed.push(id);
	},
}));

type EventData = GenerationEvent extends infer E
	? E extends GenerationEvent
		? Omit<E, "seq">
		: never
	: never;

let seq = 0;
function emit(generationId: string, ...events: EventData[]) {
	const handlers = streams.handlers.get(generationId);
	if (handlers === undefined)
		throw new Error(`not subscribed: ${generationId}`);
	for (const event of events) {
		seq += 1;
		const full = { ...event, seq };
		handlers.onEvent(full);
		if (
			full.type === "finished" ||
			full.type === "error" ||
			full.type === "aborted"
		) {
			handlers.onEnd("terminal");
		}
	}
}

function user(id: string, parentId: string | null, text: string, at: number) {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "user",
		content: [{ type: "text", text }],
		status: "complete",
		generationId: null,
		createdAt: at,
		generation: null,
	} satisfies Message;
}

function assistant(
	id: string,
	parentId: string,
	at: number,
	overrides: Partial<Message> = {},
	generation: Partial<NonNullable<Message["generation"]>> = {},
): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "assistant",
		content: [{ type: "text", text: `Reply ${id}` }],
		status: "complete",
		generationId: `g-${id}`,
		createdAt: at,
		generation: {
			id: `g-${id}`,
			provider: "p",
			model: "model-x",
			status: "complete",
			usage: { totalTokens: 1234 },
			finishReason: "stop",
			error: null,
			...generation,
		},
		...overrides,
	};
}

function conversation(
	messages: Message[],
	overrides: Partial<ConversationDetail> = {},
): ConversationDetail {
	return {
		id: "c1",
		title: "Chat",
		createdAt: 1,
		updatedAt: 1,
		deletedAt: null,
		activeLeafId: messages.at(-1)?.id ?? null,
		defaultSettings: null,
		messages,
		...overrides,
	};
}

function detailRoute(get: () => ConversationDetail): ApiRoute {
	return ["GET", /^\/api\/conversations\/c1$/, get];
}

const contentStart: EventData[] = [
	{ type: "started", generationId: "g", conversationId: "c1", messageId: "m" },
	{ type: "part-start", index: 0, partType: "text" },
];

describe("ConversationPage", () => {
	beforeEach(() => {
		streams.handlers.clear();
		streams.closed = [];
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("shows the active path with model, tokens and collapsed reasoning", async () => {
		const messages = [
			user("u1", null, "Question", 1),
			assistant("a1", "u1", 2, {
				content: [
					{ type: "reasoning", text: "Hidden thoughts" },
					{ type: "text", text: "**Answer**" },
				],
			}),
			assistant("a1b", "u1", 3),
		];
		mockApi([
			detailRoute(() => conversation(messages, { activeLeafId: "a1" })),
		]);
		await renderApp("/c/c1");

		expect(
			await screen.findByRole("heading", { name: "Chat" }),
		).toBeInTheDocument();
		expect(screen.getByText("Question")).toBeInTheDocument();
		const reply = screen.getByRole("article", { name: "Assistant message" });
		expect(within(reply).getByText("Answer").tagName).toBe("STRONG");
		expect(within(reply).getByText("model-x · 1.2k tok")).toBeInTheDocument();
		const reasoning = within(reply)
			.getByText("Hidden thoughts")
			.closest("details");
		expect(reasoning).not.toHaveAttribute("open");
		expect(screen.queryByText("Reply a1b")).toBeNull();
	});

	it("shows the branch selected with ?m=", async () => {
		const messages = [
			user("u1", null, "Question", 1),
			assistant("a1", "u1", 2),
			assistant("a1b", "u1", 3),
		];
		mockApi([
			detailRoute(() => conversation(messages, { activeLeafId: "a1b" })),
		]);
		await renderApp("/c/c1?m=a1");
		expect(await screen.findByText("Reply a1")).toBeInTheDocument();
		expect(screen.queryByText("Reply a1b")).toBeNull();
	});

	it("sends with the leaf as parent, streams the reply and stops it", async () => {
		let detail = conversation([
			user("u1", null, "Question", 1),
			assistant("a1", "u1", 2),
		]);
		const created = [
			user("u2", "a1", "Follow-up", 3),
			assistant(
				"a2",
				"u2",
				3,
				{ content: [], status: "streaming" },
				{ status: "running", usage: null, finishReason: null },
			),
		];
		const api = mockApi([
			detailRoute(() => detail),
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => ({
					messages: created,
					generation: { id: "g-a2", assistantMessageId: "a2" },
				}),
			],
			[
				"POST",
				/^\/api\/generations\/g-a2\/abort$/,
				() => {
					emit("g-a2", {
						type: "aborted",
						content: [{ type: "text", text: "Partial" }],
					});
					detail = conversation([
						...detail.messages,
						user("u2", "a1", "Follow-up", 3),
						assistant(
							"a2",
							"u2",
							3,
							{
								content: [{ type: "text", text: "Partial" }],
								status: "aborted",
							},
							{ status: "aborted" },
						),
					]);
					return new Reply(200, { aborted: true, generation: {} });
				},
			],
		]);
		await renderApp("/c/c1");
		const user_ = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await user_.type(textbox, "Follow-up");
		await user_.keyboard("{Meta>}{Enter}{/Meta}");

		await waitFor(() => expect(streams.handlers.has("g-a2")).toBe(true));
		const post = api.requests.find((r) => r.method === "POST");
		expect(post?.body).toEqual({
			parentId: "a1",
			message: { role: "user", content: [{ type: "text", text: "Follow-up" }] },
			generate: {},
		});
		expect(textbox).toHaveValue("");
		expect(screen.getByText("Follow-up")).toBeInTheDocument();

		emit("g-a2", ...contentStart, { type: "delta", index: 0, text: "Part" });
		expect(await screen.findByText("Part")).toBeInTheDocument();
		expect(screen.getByText("Generating...")).toBeInTheDocument();

		await user_.click(screen.getByRole("button", { name: "Stop" }));
		expect(await screen.findByText("Aborted")).toBeInTheDocument();
		expect(screen.getByText("Partial")).toBeInTheDocument();
		expect(
			await screen.findByRole("button", { name: "Send" }),
		).toBeInTheDocument();
		expect(
			api.requests.some(
				(r) => r.method === "POST" && r.path === "/api/generations/g-a2/abort",
			),
		).toBe(true);
	});

	it("resumes a streaming reply when reopened and refetches when it ends", async () => {
		let detail = conversation([
			user("u1", null, "Question", 1),
			assistant(
				"a1",
				"u1",
				2,
				{
					content: [{ type: "text", text: "Saved part" }],
					status: "streaming",
				},
				{ status: "running", usage: null },
			),
		]);
		const api = mockApi([detailRoute(() => detail)]);
		await renderApp("/c/c1");
		expect(await screen.findByText("Saved part")).toBeInTheDocument();
		await waitFor(() => expect(streams.handlers.has("g-a1")).toBe(true));
		expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();

		emit("g-a1", ...contentStart, {
			type: "delta",
			index: 0,
			text: "Saved part and more",
		});
		expect(await screen.findByText("Saved part and more")).toBeInTheDocument();

		const before = api.requests.filter(
			(r) => r.path === "/api/conversations/c1",
		).length;
		detail = conversation([
			user("u1", null, "Question", 1),
			assistant("a1", "u1", 2, {
				content: [{ type: "text", text: "Saved part and more!" }],
			}),
		]);
		emit("g-a1", {
			type: "finished",
			finishReason: "stop",
			usage: { totalTokens: 10 },
			content: [{ type: "text", text: "Saved part and more!" }],
		});
		expect(await screen.findByText("Saved part and more!")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				api.requests.filter((r) => r.path === "/api/conversations/c1").length,
			).toBeGreaterThan(before),
		);
		expect(
			await screen.findByRole("button", { name: "Send" }),
		).toBeInTheDocument();
	});

	it("polls for the title after the first reply", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let detail = conversation(
			[
				user("u1", null, "Question", 1),
				assistant("a1", "u1", 2, { content: [], status: "streaming" }),
			],
			{ title: null },
		);
		const api = mockApi([detailRoute(() => detail)]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.handlers.has("g-a1")).toBe(true));
		expect(
			screen.getByRole("heading", { name: "New conversation" }),
		).toBeInTheDocument();

		detail = conversation(
			[user("u1", null, "Question", 1), assistant("a1", "u1", 2)],
			{
				title: null,
			},
		);
		emit("g-a1", {
			type: "finished",
			finishReason: "stop",
			usage: null,
			content: [{ type: "text", text: "Reply a1" }],
		});
		expect(await screen.findByText("Reply a1")).toBeInTheDocument();

		detail = { ...detail, title: "Generated title" };
		const listCalls = () =>
			api.requests.filter((r) => r.path === "/api/conversations").length;
		const listBefore = listCalls();
		await vi.advanceTimersByTimeAsync(2500);
		expect(
			await screen.findByRole("heading", { name: "Generated title" }),
		).toBeInTheDocument();
		await waitFor(() => expect(listCalls()).toBeGreaterThan(listBefore));
	});

	it("shows errors with the provider response", async () => {
		mockApi([
			detailRoute(() =>
				conversation([
					user("u1", null, "Question", 1),
					assistant(
						"a1",
						"u1",
						2,
						{ content: [], status: "error" },
						{
							status: "error",
							error: {
								code: "provider_error",
								message: "Bad request from provider",
								status: 400,
								details: '{"error":{"type":"invalid_request"}}',
							},
						},
					),
				]),
			),
		]);
		await renderApp("/c/c1");
		expect(
			await screen.findByText("Bad request from provider"),
		).toBeInTheDocument();
		const details = screen.getByText("Provider response").closest("details");
		expect(details).not.toBeNull();
		await userEvent.click(screen.getByText("Provider response"));
		expect(details).toHaveAttribute("open");
		expect(details).toHaveTextContent('"type": "invalid_request"');
	});

	it("shows a live error event", async () => {
		mockApi([
			detailRoute(() =>
				conversation([
					user("u1", null, "Question", 1),
					assistant("a1", "u1", 2, { content: [], status: "streaming" }),
				]),
			),
		]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.handlers.has("g-a1")).toBe(true));
		emit("g-a1", {
			type: "error",
			error: { code: "rate_limited", message: "Too many requests" },
			content: null,
		});
		expect(await screen.findByText("Too many requests")).toBeInTheDocument();
	});

	it("sends on Enter when ui.submitKey is enter", async () => {
		const api = mockApi([
			detailRoute(() =>
				conversation([user("u1", null, "Q", 1), assistant("a1", "u1", 2)]),
			),
			[
				"GET",
				/^\/api\/config\/app$/,
				() => ({
					defaultPresetId: null,
					titleGeneration: null,
					ui: { submitKey: "enter" },
				}),
			],
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => new Reply(409, { error: { code: "conflict", message: "Nope" } }),
			],
		]);
		await renderApp("/c/c1");
		await screen.findByText("Reply a1");
		await waitFor(() =>
			expect(api.requests.some((r) => r.path === "/api/config/app")).toBe(true),
		);
		await screen.findByText("Enter to send, Shift+Enter for a new line");
		const textbox = screen.getByRole("textbox", { name: "Message" });
		await userEvent.type(textbox, "Hi{Enter}");
		await waitFor(() =>
			expect(
				api.requests.some(
					(r) =>
						r.method === "POST" && r.path === "/api/conversations/c1/messages",
				),
			).toBe(true),
		);
		expect(await screen.findByText("Nope")).toBeInTheDocument();
		expect(textbox).toHaveValue("Hi");
	});

	it("reports a missing conversation", async () => {
		mockApi();
		await renderApp("/c/c1");
		expect(
			await screen.findByText("This conversation does not exist."),
		).toBeInTheDocument();
	});
});
