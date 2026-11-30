import type { GenerationEventData } from "@caw/core/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDetail, Message } from "../lib/api-types.ts";
import type { GenerationStreamHandlers } from "../lib/generation-stream.ts";
import { type ApiRoute, mockApi, renderApp } from "../test-utils.tsx";

const streams = vi.hoisted(() => ({
	handlers: new Map<string, GenerationStreamHandlers>(),
}));

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: (id: string, handlers: GenerationStreamHandlers) => {
		streams.handlers.set(id, handlers);
		return () => streams.handlers.delete(id);
	},
}));

// The "Ask" button on selections comes later; until then each reply gets a
// test button that opens a new aside through the page's opener.
vi.mock("../components/chat/message-view.tsx", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../components/chat/message-view.tsx")
		>();
	const { useAsideOpener } = await import("../components/chat/aside-opener.ts");
	function MessageView(props: Parameters<typeof actual.MessageView>[0]) {
		const open = useAsideOpener();
		return createElement(
			"div",
			null,
			createElement(actual.MessageView, props),
			props.message.role === "assistant" &&
				createElement(
					"button",
					{
						type: "button",
						onClick: () => open?.(props.message.id, "quoted\ntext"),
					},
					`Ask about ${props.message.id}`,
				),
		);
	}
	return { ...actual, MessageView };
});

function emit(generationId: string, ...events: GenerationEventData[]) {
	const handlers = streams.handlers.get(generationId);
	if (handlers === undefined)
		throw new Error(`not subscribed: ${generationId}`);
	let seq = 0;
	for (const event of events) {
		seq += 1;
		handlers.onEvent({ ...event, seq });
	}
}

function user(
	id: string,
	parentId: string | null,
	text: string,
	at: number,
	quote?: string,
): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "user",
		content: [{ type: "text", text }],
		status: "complete",
		generationId: null,
		createdAt: at,
		aside: quote === undefined ? null : { quote },
		generation: null,
	};
}

function assistant(
	id: string,
	parentId: string,
	at: number,
	streaming = false,
): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "assistant",
		content: streaming ? [] : [{ type: "text", text: `Reply ${id}` }],
		status: streaming ? "streaming" : "complete",
		generationId: `g-${id}`,
		createdAt: at,
		aside: null,
		generation: {
			id: `g-${id}`,
			provider: "p",
			model: "model-x",
			status: streaming ? "running" : "complete",
			usage: null,
			finishReason: streaming ? null : "stop",
			error: null,
		},
	};
}

// u1 ─ a1 ─ u2 ─ a2 (active)
//       └ x1 [the quote] ─ xa1
function base(): Message[] {
	return [
		user("u1", null, "Question", 1),
		assistant("a1", "u1", 2),
		user("u2", "a1", "Follow-up", 3),
		assistant("a2", "u2", 4),
		user("x1", "a1", "Explain x1", 5, "the quote"),
		assistant("xa1", "x1", 6),
	];
}

function conversation(messages: Message[]): ConversationDetail {
	return {
		id: "c1",
		title: "Chat",
		createdAt: 1,
		updatedAt: 1,
		deletedAt: null,
		activeLeafId: "a2",
		defaultSettings: null,
		messages,
	};
}

// Serves the conversation and adds posted messages without moving the
// active leaf, like the server does inside asides.
function asideApi(
	messages: Message[],
	created: Message[] = [],
): { routes: ApiRoute[]; detail: () => ConversationDetail } {
	let detail = conversation(messages);
	return {
		detail: () => detail,
		routes: [
			["GET", /^\/api\/conversations\/c1$/, () => detail],
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => {
					detail = { ...detail, messages: [...detail.messages, ...created] };
					const reply = created.find((m) => m.role === "assistant");
					return {
						messages: created,
						generation:
							reply === undefined
								? null
								: { id: `g-${reply.id}`, assistantMessageId: reply.id },
					};
				},
			],
		],
	};
}

function stubWidth(wide: boolean) {
	vi.stubGlobal("matchMedia", (query: string) =>
		Object.assign(new EventTarget(), {
			matches: wide,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
		}),
	);
}

const mainThread = () => screen.getByRole("region", { name: "Main thread" });
const asidePane = () => screen.getByRole("complementary", { name: "Aside" });

describe("aside pane", () => {
	beforeEach(() => {
		streams.handlers.clear();
		stubWidth(true);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("shows the aside of ?aside= in the pane and not on the main thread", async () => {
		const api = asideApi(base());
		mockApi(api.routes);
		await renderApp("/c/c1?aside=x1");

		const pane = await screen.findByRole("complementary", { name: "Aside" });
		expect(within(pane).getByText("Explain x1")).toBeInTheDocument();
		expect(within(pane).getByText("Reply xa1")).toBeInTheDocument();
		expect(within(pane).queryByText("Reply a1")).toBeNull();
		expect(
			within(pane).getByRole("button", { name: "the quote" }),
		).toBeInTheDocument();
		expect(
			within(pane).queryByRole("button", { name: "Back to the outer aside" }),
		).toBeNull();

		const main = mainThread();
		expect(within(main).getByText("Reply a2")).toBeInTheDocument();
		expect(within(main).queryByText("Explain x1")).toBeNull();
		expect(within(main).queryByText("Reply xa1")).toBeNull();
		// The aside is not a version of the main thread's follow-up.
		expect(within(main).queryByText("1/2")).toBeNull();
		expect(
			within(main).getByRole("button", { name: "1 aside" }),
		).toBeInTheDocument();
	});

	it.each([
		["a message on the main thread", "a2"],
		["an unknown message", "missing"],
	])("shows no pane for %s", async (_, id) => {
		mockApi(asideApi(base()).routes);
		await renderApp(`/c/c1?aside=${id}`);
		expect(await screen.findByText("Reply a2")).toBeInTheDocument();
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
		expect(screen.queryByText("Reply xa1")).toBeNull();
	});

	it("sends under the aside's leaf and follows the new reply", async () => {
		const api = asideApi(base(), [
			user("xu2", "xa1", "More", 7),
			assistant("xa2", "xu2", 7, true),
		]);
		const requests = mockApi(api.routes).requests;
		const { router } = await renderApp("/c/c1?aside=xa1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });

		const user_ = userEvent.setup();
		await user_.type(
			within(pane).getByRole("textbox", { name: "Message" }),
			"More",
		);
		await user_.click(within(pane).getByRole("button", { name: "Send" }));

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa2" }),
		);
		expect(requests.find((r) => r.method === "POST")?.body).toEqual({
			parentId: "xa1",
			message: { role: "user", content: [{ type: "text", text: "More" }] },
			generate: {},
		});
		expect(within(asidePane()).getByText("More")).toBeInTheDocument();
		await waitFor(() => expect(streams.handlers.has("g-xa2")).toBe(true));
		emit(
			"g-xa2",
			{
				type: "started",
				generationId: "g-xa2",
				conversationId: "c1",
				purpose: "reply",
				messageId: "xa2",
			},
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Streaming answer" },
		);
		expect(
			await within(asidePane()).findByText("Streaming answer"),
		).toBeInTheDocument();
		expect(
			within(asidePane()).getByRole("button", { name: "Stop" }),
		).toBeInTheDocument();

		// The main thread stays where it was.
		const main = mainThread();
		expect(within(main).getByText("Reply a2")).toBeInTheDocument();
		expect(within(main).queryByText("More")).toBeNull();
		expect(
			within(main).getByRole("button", { name: "Send" }),
		).toBeInTheDocument();
	});

	it("opens a new aside as a draft and creates it on the first send", async () => {
		const api = asideApi(base(), [
			user("y1", "a2", "Why?", 8, "quoted\ntext"),
			assistant("ya1", "y1", 8, true),
		]);
		const requests = mockApi(api.routes).requests;
		const { router } = await renderApp("/c/c1");
		await userEvent.click(
			await screen.findByRole("button", { name: "Ask about a2" }),
		);

		const pane = await screen.findByRole("complementary", { name: "Aside" });
		const textbox = within(pane).getByRole("textbox", { name: "Message" });
		if (!(textbox instanceof HTMLTextAreaElement)) throw new Error("no text");
		expect(textbox).toHaveValue(
			"> quoted\n> text\n\nここについて詳しく説明して",
		);
		await waitFor(() => expect(textbox).toHaveFocus());
		expect(textbox.selectionStart).toBe(textbox.value.length);
		expect(
			within(pane).getByRole("button", { name: "quoted text" }),
		).toBeInTheDocument();
		// Nothing is created until the draft is sent.
		expect(requests.some((r) => r.method === "POST")).toBe(false);
		expect(router.state.location.search).toEqual({});

		await userEvent.clear(textbox);
		await userEvent.type(textbox, "Why?");
		await userEvent.click(within(pane).getByRole("button", { name: "Send" }));

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "ya1" }),
		);
		expect(requests.find((r) => r.method === "POST")?.body).toEqual({
			parentId: "a2",
			message: {
				role: "user",
				content: [{ type: "text", text: "Why?" }],
				aside: { quote: "quoted\ntext" },
			},
			generate: {},
		});
		expect(within(asidePane()).getByText("Why?")).toBeInTheDocument();
		await waitFor(() => expect(streams.handlers.has("g-ya1")).toBe(true));
		expect(within(mainThread()).queryByText("Why?")).toBeNull();
	});

	it("closes with the close button only", async () => {
		mockApi(asideApi(base()).routes);
		const { router } = await renderApp("/c/c1?m=a2&aside=xa1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.click(
			within(pane).getByRole("textbox", { name: "Message" }),
		);
		await userEvent.keyboard("{Escape}");
		expect(asidePane()).toBeInTheDocument();

		await userEvent.click(
			within(pane).getByRole("button", { name: "Close aside" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ m: "a2" }),
		);
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
	});

	it("discards a draft when closed", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		await userEvent.click(
			await screen.findByRole("button", { name: "Ask about a1" }),
		);
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.click(
			within(pane).getByRole("button", { name: "Close aside" }),
		);
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
	});

	it("opens an aside from the reply's list of asides", async () => {
		// Two questions about the same quote, one about another.
		const messages = [
			...base(),
			user("x2", "a1", "Explain x2", 7, "the quote"),
			assistant("xb1", "x2", 8),
			user("z1", "a1", "Explain z1", 9, "another\nquote"),
			assistant("za1", "z1", 10),
		];
		mockApi(asideApi(messages).routes);
		const { router } = await renderApp("/c/c1");
		const main = await screen.findByRole("region", { name: "Main thread" });
		await userEvent.click(
			await within(main).findByRole("button", { name: "2 asides" }),
		);
		const items = await screen.findAllByRole("menuitem");
		expect(items.map((item) => item.textContent)).toEqual([
			"the quote2 questions",
			"another quote1 question",
		]);
		await userEvent.click(screen.getByRole("menuitem", { name: /^the quote/ }));

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xb1" }),
		);
		const pane = asidePane();
		expect(within(pane).getByText("Explain x2")).toBeInTheDocument();
		expect(within(pane).getByText("2/2")).toBeInTheDocument();
	});

	it("switches between aside roots with the same quote in the URL", async () => {
		const messages = [
			...base(),
			user("x2", "a1", "Explain x2", 7, "the quote"),
			assistant("xb1", "x2", 8),
		];
		const requests = mockApi(asideApi(messages).routes).requests;
		const { router } = await renderApp("/c/c1?aside=xb1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.click(
			within(pane).getByRole("button", { name: "Previous version" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa1" }),
		);
		expect(within(asidePane()).getByText("Explain x1")).toBeInTheDocument();
		expect(within(asidePane()).queryByText("Explain x2")).toBeNull();
		// The active leaf is not touched.
		expect(requests.some((r) => r.method === "PATCH")).toBe(false);
	});

	it("goes back from a nested aside to the outer one", async () => {
		const messages = [
			...base(),
			user("n1", "xa1", "Inner", 7, "inner quote"),
			assistant("na1", "n1", 8),
		];
		mockApi(asideApi(messages).routes);
		const { router } = await renderApp("/c/c1?aside=na1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		expect(within(pane).getByText("Inner")).toBeInTheDocument();
		expect(within(pane).queryByText("Explain x1")).toBeNull();
		await userEvent.click(
			within(pane).getByRole("button", { name: "Back to the outer aside" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa1" }),
		);
		expect(within(asidePane()).getByText("Explain x1")).toBeInTheDocument();
		expect(
			within(asidePane()).getByRole("button", { name: "1 aside" }),
		).toBeInTheDocument();
	});

	it("scrolls the main thread to the source reply from the quote", async () => {
		const scrolled: Element[] = [];
		vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
			this: Element,
		) {
			scrolled.push(this);
		});
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1?aside=xa1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		scrolled.length = 0;
		await userEvent.click(
			within(pane).getByRole("button", { name: "the quote" }),
		);
		const source = within(mainThread())
			.getByText("Reply a1")
			.closest("article");
		expect(scrolled).toEqual([source]);
	});

	it("keeps the pane when sending on the main thread", async () => {
		const api = asideApi(base(), [
			user("u3", "a2", "Next", 7),
			assistant("a3", "u3", 7, true),
		]);
		const requests = mockApi(api.routes).requests;
		const { router } = await renderApp("/c/c1?m=a2&aside=xa1");
		const main = await screen.findByRole("region", { name: "Main thread" });
		await userEvent.type(
			within(main).getByRole("textbox", { name: "Message" }),
			"Next",
		);
		await userEvent.click(within(main).getByRole("button", { name: "Send" }));
		await waitFor(() => expect(streams.handlers.has("g-a3")).toBe(true));
		expect(requests.find((r) => r.method === "POST")?.body).toMatchObject({
			parentId: "a2",
		});
		expect(within(mainThread()).getByText("Next")).toBeInTheDocument();
		// `?m=` is dropped as the active leaf moved; the aside stays open.
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa1" }),
		);
		expect(within(asidePane()).getByText("Reply xa1")).toBeInTheDocument();
	});

	it("shows the pane over the main thread on narrow screens", async () => {
		stubWidth(false);
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1?aside=xa1");
		const sheet = await screen.findByRole("dialog", { name: "Aside" });
		expect(within(sheet).getByText("Reply xa1")).toBeInTheDocument();
		await act(async () => {
			await userEvent.keyboard("{Escape}");
		});
		expect(screen.getByRole("dialog", { name: "Aside" })).toBeInTheDocument();
		await userEvent.click(
			within(sheet).getByRole("button", { name: "Close aside" }),
		);
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Aside" })).toBeNull(),
		);
	});
});
