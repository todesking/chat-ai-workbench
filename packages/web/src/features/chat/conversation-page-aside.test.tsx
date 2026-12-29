import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../api/queries.ts";
import type { ConversationDetail, Message } from "../../api/types.ts";
import { formatDateTime } from "../../lib/format.ts";
import { conversation, message } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import {
	type ApiRoute,
	answerUnsaved,
	deferred,
	expectNameInTooltip,
	mockApi,
	renderApp,
} from "../../test-utils.tsx";

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

function textNode(container: Element, includes: string): Text {
	const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node instanceof Text && node.data.includes(includes)) return node;
	}
	throw new Error(`no text node with ${includes}`);
}

// Selects from the start of `from` to the end of `to` (texts within `scope`)
// as a user would, which fires "selectionchange".
function selectText(scope: HTMLElement, from: string, to = from) {
	const start = textNode(scope, from);
	const end = textNode(scope, to);
	const range = document.createRange();
	range.setStart(start, start.data.indexOf(from));
	range.setEnd(end, end.data.indexOf(to) + to.length);
	const selection = document.getSelection();
	if (selection === null) throw new Error("no selection");
	selection.removeAllRanges();
	selection.addRange(range);
}

// u1 ─ a1 ─ u2 ─ a2 (active)
//       └ x1 [the quote] ─ xa1
function base(): Message[] {
	return [
		message.user("u1", { text: "Question", createdAt: 1 }),
		message.reply("a1", { parentId: "u1", text: "Reply a1", createdAt: 2 }),
		message.user("u2", { parentId: "a1", text: "Follow-up", createdAt: 3 }),
		message.reply("a2", { parentId: "u2", text: "Reply a2", createdAt: 4 }),
		message.user("x1", {
			parentId: "a1",
			text: "Explain x1",
			createdAt: 5,
			aside: { quote: "the quote" },
		}),
		message.reply("xa1", { parentId: "x1", text: "Reply xa1", createdAt: 6 }),
	];
}

// Serves the conversation and adds posted messages without moving the
// active leaf, like the server does inside asides.
function asideApi(
	messages: Message[],
	created: Message[] = [],
	gate?: Promise<void>,
): { routes: ApiRoute[]; detail: () => ConversationDetail } {
	let detail = conversation.detail("c1", { activeLeafId: "a2", messages });
	return {
		detail: () => detail,
		routes: [
			["GET", /^\/api\/conversations\/c1$/, () => detail],
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				async () => {
					await gate;
					detail = { ...detail, messages: [...detail.messages, ...created] };
					const reply = created.find((m) => m.role === "assistant");
					return {
						messages: created,
						generation:
							reply === undefined
								? null
								: { id: `g-${reply.id}`, messageId: reply.id },
					};
				},
			],
		],
	};
}

// Returns a function changing the width later.
function stubWidth(wide: boolean): (wide: boolean) => void {
	const lists = new EventTarget();
	let matches = wide;
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches,
		media: query,
		onchange: null,
		addEventListener: lists.addEventListener.bind(lists),
		removeEventListener: lists.removeEventListener.bind(lists),
		addListener: () => {},
		removeListener: () => {},
	}));
	return (next) =>
		act(() => {
			matches = next;
			lists.dispatchEvent(new Event("change"));
		});
}

// Replaces the text of a reply.
function withReply(messages: Message[], id: string, text: string): Message[] {
	return messages.map((message) =>
		message.id === id
			? { ...message, content: [{ type: "text", text }] }
			: message,
	);
}

async function findReply(
	scope: () => HTMLElement,
	id: string,
): Promise<HTMLElement> {
	return waitFor(() => {
		const reply = scope().querySelector<HTMLElement>(
			`article[data-message-id="${id}"]`,
		);
		if (reply === null) throw new Error(`no reply ${id}`);
		return reply;
	});
}

const mainThread = () => screen.getByRole("region", { name: "Main thread" });
const asidePane = () => screen.getByRole("complementary", { name: "Aside" });
const askDialog = () => screen.getByRole("dialog", { name: "New aside" });
const queryAskDialog = () =>
	screen.queryByRole("dialog", { name: "New aside" });

// Asks about the text selected; the text box of the dialog that opens.
async function ask(): Promise<HTMLElement> {
	await userEvent.click(await screen.findByRole("button", { name: "Ask" }));
	const dialog = await screen.findByRole("dialog", { name: "New aside" });
	return within(dialog).getByRole("textbox", { name: "Message" });
}

describe("aside pane", () => {
	beforeEach(() => {
		streams.reset();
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

		expect(
			within(pane)
				.getAllByRole("time")
				.map((time) => time.textContent),
		).toEqual([formatDateTime(5), formatDateTime(6)]);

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
			message.user("xu2", { parentId: "xa1", text: "More", createdAt: 7 }),
			message.reply("xa2", {
				parentId: "xu2",
				createdAt: 7,
				generation: { status: "running" },
			}),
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
		await waitFor(() => expect(streams.has("g-xa2")).toBe(true));
		streams.emit(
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

	it("asks about a selection in a reply in a dialog and creates the aside when it is sent", async () => {
		const quote = "Some **bold** words\n\nand more";
		const messages = withReply(base(), "a2", `${quote} after.`);
		const api = asideApi(messages, [
			message.user("y1", {
				parentId: "a2",
				text: "Why?",
				createdAt: 8,
				aside: { quote },
			}),
			message.reply("ya1", {
				parentId: "y1",
				createdAt: 8,
				generation: { status: "running" },
			}),
		]);
		const requests = mockApi(api.routes).requests;
		const { router } = await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");

		selectText(reply, "Some", "and more");
		const textbox = await ask();
		if (!(textbox instanceof HTMLTextAreaElement)) throw new Error("no text");
		expect(textbox).toHaveValue(
			"> Some **bold** words\n> \n> and more\n\nここについて詳しく説明して",
		);
		await waitFor(() => expect(textbox).toHaveFocus());
		expect(textbox.selectionStart).toBe(textbox.value.length);
		// The selection is cleared with the button.
		expect(document.getSelection()?.toString()).toBe("");
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: "Ask" })).toBeNull(),
		);
		// Nothing is created or shown until it is sent.
		expect(requests.some((r) => r.method === "POST")).toBe(false);
		expect(screen.queryByText("Some **bold** words and more")).toBeNull();
		expect(router.state.location.search).toEqual({});

		await userEvent.clear(textbox);
		await userEvent.type(textbox, "Why?");
		await userEvent.click(
			within(askDialog()).getByRole("button", { name: "Send" }),
		);

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "ya1" }),
		);
		expect(queryAskDialog()).toBeNull();
		expect(requests.find((r) => r.method === "POST")?.body).toEqual({
			parentId: "a2",
			message: {
				role: "user",
				content: [{ type: "text", text: "Why?" }],
				aside: { quote },
			},
			generate: {},
		});
		const pane = asidePane();
		expect(within(pane).getByText("Why?")).toBeInTheDocument();
		expect(
			within(pane).getByRole("button", {
				name: "Some **bold** words and more",
			}),
		).toBeInTheDocument();
		await waitFor(() => expect(streams.has("g-ya1")).toBe(true));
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

	it("opens an aside from the reply's list of asides", async () => {
		// Two questions about the same quote, one about another.
		const messages = [
			...base(),
			message.user("x2", {
				parentId: "a1",
				text: "Explain x2",
				createdAt: 7,
				aside: { quote: "the quote" },
			}),
			message.reply("xb1", { parentId: "x2", createdAt: 8 }),
			message.user("z1", {
				parentId: "a1",
				text: "Explain z1",
				createdAt: 9,
				aside: { quote: "another\nquote" },
			}),
			message.reply("za1", { parentId: "z1", createdAt: 10 }),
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
			message.user("x2", {
				parentId: "a1",
				text: "Explain x2",
				createdAt: 7,
				aside: { quote: "the quote" },
			}),
			message.reply("xb1", { parentId: "x2", createdAt: 8 }),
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

	it("keeps the unsent text of each aside root, but not of a new aside", async () => {
		const messages = [
			...base(),
			message.user("x2", {
				parentId: "a1",
				text: "Explain x2",
				createdAt: 7,
				aside: { quote: "the quote" },
			}),
			message.reply("xb1", { parentId: "x2", createdAt: 8 }),
		];
		mockApi(asideApi(messages).routes);
		const { router } = await renderApp("/c/c1?aside=xb1");
		const paneMessage = () =>
			within(asidePane()).getByRole("textbox", { name: "Message" });
		const user_ = userEvent.setup();
		await screen.findByRole("complementary", { name: "Aside" });
		await user_.type(paneMessage(), "About x2");

		await user_.click(
			within(asidePane()).getByRole("button", { name: "Previous version" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa1" }),
		);
		expect(paneMessage()).toHaveValue("");
		await user_.type(paneMessage(), "About x1");

		await act(() => router.navigate({ to: "/" }));
		expect(
			await screen.findByRole("heading", { name: "New chat" }),
		).toBeInTheDocument();
		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
				search: { aside: "xa1" },
			}),
		);
		await waitFor(() => expect(paneMessage()).toHaveValue("About x1"));
		expect(
			within(mainThread()).getByRole("textbox", { name: "Message" }),
		).toHaveValue("");
		await user_.click(
			within(asidePane()).getByRole("button", { name: "Next version" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xb1" }),
		);
		expect(paneMessage()).toHaveValue("About x2");

		const before = sessionStorage.length;
		selectText(await findReply(mainThread, "a2"), "Reply");
		const textbox = await ask();
		expect(textbox).toHaveValue("> Reply\n\nここについて詳しく説明して");
		await user_.type(textbox, " more");
		expect(sessionStorage.length).toBe(before);
	});

	it("goes back from a nested aside to the outer one", async () => {
		const messages = [
			...base(),
			message.user("n1", {
				parentId: "xa1",
				text: "Inner",
				createdAt: 7,
				aside: { quote: "inner quote" },
			}),
			message.reply("na1", { parentId: "n1", createdAt: 8 }),
		];
		mockApi(asideApi(messages).routes);
		const { router } = await renderApp("/c/c1?aside=na1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		expect(within(pane).getByText("Inner")).toBeInTheDocument();
		expect(within(pane).queryByText("Explain x1")).toBeNull();
		for (const name of ["Back to the outer aside", "Close aside"]) {
			await expectNameInTooltip(
				within(pane).getByRole("button", { name }),
				name,
			);
		}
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
			message.user("u3", { parentId: "a2", text: "Next", createdAt: 7 }),
			message.reply("a3", {
				parentId: "u3",
				createdAt: 7,
				generation: { status: "running" },
			}),
		]);
		const requests = mockApi(api.routes).requests;
		const { router } = await renderApp("/c/c1?m=a2&aside=xa1");
		const main = await screen.findByRole("region", { name: "Main thread" });
		await userEvent.type(
			within(main).getByRole("textbox", { name: "Message" }),
			"Next",
		);
		await userEvent.click(within(main).getByRole("button", { name: "Send" }));
		await waitFor(() => expect(streams.has("g-a3")).toBe(true));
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

// Lets the queued "selectionchange" event fire, and a navigation started by a
// response take effect.
async function settle() {
	await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

const askButton = () => screen.queryByRole("button", { name: "Ask" });

describe("while a post is being answered", () => {
	beforeEach(() => {
		streams.reset();
		stubWidth(true);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	// The aside x1 with another root x2 for the same quote. Posts add `xu2` and
	// its reply `xa2` under x1's leaf, or what `created` gives, once `gate` is
	// resolved.
	async function setup(
		path: string,
		created = [
			message.user("xu2", { parentId: "xa1", text: "More", createdAt: 9 }),
			message.reply("xa2", {
				parentId: "xu2",
				createdAt: 10,
				generation: { status: "running" },
			}),
		],
	) {
		const gate = deferred();
		const messages = [
			...base(),
			message.user("x2", {
				parentId: "a1",
				text: "Explain x2",
				createdAt: 7,
				aside: { quote: "the quote" },
			}),
			message.reply("xb1", { parentId: "x2", text: "Reply xb1", createdAt: 8 }),
		];
		const presets = [
			{ id: "p1", name: "One", settings: { provider: "p", model: "m1" } },
			{ id: "p2", name: "Two", settings: { provider: "p", model: "m2" } },
		];
		const { requests } = mockApi([
			...asideApi(messages, created, gate.promise).routes,
			[
				"GET",
				/^\/api\/conversations\/c2$/,
				() => conversation.detail("c2", { title: "Other chat" }),
			],
			[
				"GET",
				/^\/api\/conversations\/c1\/effective-settings$/,
				() => ({
					settings: { provider: "p", model: "m1", presetId: "p1" },
					source: { type: "default-preset", presetId: "p1" },
				}),
			],
			["GET", /^\/api\/presets$/, () => presets],
			["GET", /^\/api\/providers$/, () => []],
		]);
		const app = await renderApp(path);
		return {
			...app,
			posted: () =>
				waitFor(() =>
					expect(requests.some((r) => r.method === "POST")).toBe(true),
				),
			// Answers the post and waits until its result has been handled.
			answer: async () => {
				gate.resolve();
				await waitFor(() => expect(app.queryClient.isMutating()).toBe(0));
				await settle();
				const leaf = created.at(-1)?.id;
				const cached = app.queryClient.getQueryData<ConversationDetail>(
					queryKeys.conversation("c1"),
				);
				expect(cached?.messages.some((m) => m.id === leaf)).toBe(true);
			},
		};
	}

	const textbox = (scope: HTMLElement) =>
		within(scope).getByRole("textbox", { name: "Message" });
	const sendIn = async (scope: HTMLElement, text: string) => {
		await userEvent.type(textbox(scope), text);
		await userEvent.click(within(scope).getByRole("button", { name: "Send" }));
	};
	const findPane = () => screen.findByRole("complementary", { name: "Aside" });
	const presetIn = (scope: HTMLElement) =>
		within(scope).getByRole("button", { name: "Preset" });
	const choosePresetTwo = async (scope: HTMLElement) => {
		await userEvent.click(
			await within(scope).findByRole("button", { name: "Preset" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Two" }));
		expect(presetIn(scope)).toHaveTextContent("Two");
	};
	const askAbout = async (id: string, text: string) => {
		selectText(await findReply(mainThread, id), text);
		await ask();
		return askDialog();
	};
	// Closes the dialog while what it sent is being answered.
	const closeAskDialog = async () => {
		await userEvent.click(
			within(askDialog()).getByRole("button", { name: "Close" }),
		);
		expect(queryAskDialog()).toBeNull();
	};
	const ASKED = [
		message.user("y1", {
			parentId: "a2",
			text: "Why?",
			createdAt: 9,
			aside: { quote: "Reply" },
		}),
		message.reply("ya1", {
			parentId: "y1",
			createdAt: 10,
			generation: { status: "running" },
		}),
	];

	it("shows the new branch and clears the settings sent when nothing else was opened", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xa1");
		const pane = await findPane();
		await choosePresetTwo(pane);
		await sendIn(pane, "More");
		await posted();
		await answer();
		expect(router.state.location.search).toEqual({ aside: "xa2" });
		expect(within(asidePane()).getByText("More")).toBeInTheDocument();
		expect(textbox(asidePane())).toHaveValue("");
		expect(presetIn(asidePane())).toHaveTextContent("One");
	});

	it("shows a new aside with an empty composer in place of the one open", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xa1", ASKED);
		await userEvent.type(textbox(await findPane()), "Unsent");
		const dialog = await askAbout("a2", "Reply");
		await choosePresetTwo(dialog);
		await sendIn(dialog, " Why?");
		await posted();
		expect(textbox(dialog)).toHaveAttribute("readonly");
		expect(router.state.location.search).toEqual({ aside: "xa1" });
		await answer();
		expect(queryAskDialog()).toBeNull();
		expect(router.state.location.search).toEqual({ aside: "ya1" });
		expect(within(asidePane()).getByText("Why?")).toBeInTheDocument();
		expect(textbox(asidePane())).toHaveValue("");
		expect(presetIn(asidePane())).toHaveTextContent("One");
		expect(screen.queryByText("Aside created")).toBeNull();
	});

	it("keeps the text and settings of a new aside asked for after sending in the pane", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xa1");
		await sendIn(await findPane(), "More");
		await posted();
		const dialog = await askAbout("a2", "Reply a2");
		await userEvent.type(textbox(dialog), " in short");
		await choosePresetTwo(dialog);

		await answer();
		expect(router.state.location.search).toEqual({ aside: "xa2" });
		expect(askDialog()).toBe(dialog);
		expect(textbox(dialog)).toHaveValue(
			"> Reply a2\n\nここについて詳しく説明して in short",
		);
		expect(presetIn(dialog)).toHaveTextContent("Two");
	});

	it("tells of a new aside whose dialog was closed, and leaves the pane and the next dialog alone", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xa1", ASKED);
		await sendIn(await askAbout("a2", "Reply"), " Why?");
		await posted();
		await closeAskDialog();
		await userEvent.type(textbox(asidePane()), "Not sent yet");
		const next = await askAbout("a1", "Reply a1");
		await userEvent.type(textbox(next), " in short");

		await answer();
		expect(router.state.location.search).toEqual({ aside: "xa1" });
		expect(askDialog()).toBe(next);
		expect(textbox(next)).toHaveValue(
			"> Reply a1\n\nここについて詳しく説明して in short",
		);
		await userEvent.keyboard("{Escape}");
		await answerUnsaved("Discard changes");
		expect(textbox(asidePane())).toHaveValue("Not sent yet");

		expect(screen.getByText("Aside created")).toBeInTheDocument();
		await userEvent.click(screen.getByRole("link", { name: "Open" }));
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "ya1" }),
		);
		expect(within(asidePane()).getByText("Why?")).toBeInTheDocument();
	});

	it("tells of a new aside on another page opened after sending it", async () => {
		const { router, posted, answer } = await setup("/c/c1", ASKED);
		await sendIn(await askAbout("a2", "Reply"), " Why?");
		await posted();
		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c2" },
			}),
		);
		expect(
			await screen.findByRole("heading", { name: "Other chat" }),
		).toBeInTheDocument();
		expect(queryAskDialog()).toBeNull();
		await answer();
		expect(router.state.location.pathname).toBe("/c/c2");
		await userEvent.click(screen.getByRole("link", { name: "Open" }));
		await waitFor(() =>
			expect(router.state.location.href).toBe("/c/c1?aside=ya1"),
		);
	});

	it("keeps the pane closed", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xa1");
		const pane = await findPane();
		await sendIn(pane, "More");
		await posted();
		await userEvent.click(
			within(pane).getByRole("button", { name: "Close aside" }),
		);
		await answer();
		expect(router.state.location.search).toEqual({});
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
	});

	it("keeps the pane closed by going back", async () => {
		const { router, posted, answer } = await setup("/c/c1");
		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
				search: { aside: "xa1" },
			}),
		);
		await sendIn(await findPane(), "More");
		await posted();
		act(() => router.history.back());
		await waitFor(() =>
			expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull(),
		);
		await answer();
		expect(router.state.location.search).toEqual({});
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
	});

	it("keeps another version of the aside with its unsent text", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xb1", [
			message.user("xu3", { parentId: "xb1", text: "More", createdAt: 9 }),
			message.reply("xa3", {
				parentId: "xu3",
				createdAt: 10,
				generation: { status: "running" },
			}),
		]);
		const switchTo = async (name: string, aside: string) => {
			await userEvent.click(within(asidePane()).getByRole("button", { name }));
			await waitFor(() =>
				expect(router.state.location.search).toEqual({ aside }),
			);
		};
		await findPane();
		await switchTo("Previous version", "xa1");
		await userEvent.type(textbox(asidePane()), "About x1");
		await switchTo("Next version", "xb1");
		await sendIn(asidePane(), "More");
		await posted();
		await switchTo("Previous version", "xa1");
		await answer();
		expect(router.state.location.search).toEqual({ aside: "xa1" });
		expect(textbox(asidePane())).toHaveValue("About x1");
	});

	it("keeps the pane closed after regenerating a reply", async () => {
		const { router, posted, answer } = await setup("/c/c1?aside=xa1", [
			message.reply("xa1b", {
				parentId: "x1",
				createdAt: 9,
				generation: { status: "running" },
			}),
		]);
		const pane = await findPane();
		await userEvent.click(
			within(pane).getByRole("button", { name: "Regenerate" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate" }),
		);
		await posted();
		await userEvent.click(
			within(pane).getByRole("button", { name: "Close aside" }),
		);
		await answer();
		expect(router.state.location.search).toEqual({});
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
	});

	it.each([
		["in an aside", "/c/c1?aside=xa1", "Aside", undefined],
		[
			"on the main thread with ?m=",
			"/c/c1?m=a2",
			"Main thread",
			[
				message.user("u3", { parentId: "a2", text: "More", createdAt: 9 }),
				message.reply("a3", {
					parentId: "u3",
					createdAt: 10,
					generation: { status: "running" },
				}),
			],
		],
	])(
		"stays on another conversation opened after sending %s",
		async (_, path, name, created) => {
			const { router, posted, answer } = await setup(path, created);
			const scope = await screen.findByRole(
				name === "Aside" ? "complementary" : "region",
				{ name },
			);
			await sendIn(scope, "More");
			await posted();
			await act(() =>
				router.navigate({
					to: "/c/$conversationId",
					params: { conversationId: "c2" },
				}),
			);
			expect(
				await screen.findByRole("heading", { name: "Other chat" }),
			).toBeInTheDocument();
			await answer();
			expect(router.state.location.pathname).toBe("/c/c2");
			expect(router.state.location.search).toEqual({});
		},
	);
});

describe("when the width changes", () => {
	let setWide: (wide: boolean) => void;

	beforeEach(() => {
		streams.reset();
		setWide = stubWidth(true);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const png = new File([new Uint8Array([1])], "shot.png", {
		type: "image/png",
	});
	const shot = {
		type: "file",
		blobHash: "a".repeat(64),
		mediaType: "image/png",
		filename: "shot.png",
	};

	async function setup(
		path: string,
		{
			messages = base(),
			uploads,
			posts,
			created = [
				message.user("y1", {
					parentId: "a2",
					text: "Why?",
					createdAt: 9,
					aside: { quote: "Reply" },
				}),
				message.reply("ya1", {
					parentId: "y1",
					createdAt: 10,
					generation: { status: "running" },
				}),
			],
		}: {
			messages?: Message[];
			uploads?: Promise<void>;
			posts?: Promise<void>;
			created?: Message[];
		} = {},
	) {
		const { requests } = mockApi([
			...asideApi(messages, created, posts).routes,
			[
				"POST",
				/^\/api\/blobs$/,
				async () => {
					await uploads;
					return {
						hash: shot.blobHash,
						mediaType: shot.mediaType,
						size: 1,
						filename: shot.filename,
					};
				},
			],
		]);
		const app = await renderApp(path);
		await screen.findByRole("region", { name: "Main thread" });
		return {
			...app,
			posts: () => requests.filter((r) => r.path.endsWith("/messages")),
		};
	}

	const sheet = () => screen.getByRole("dialog", { name: "Aside" });
	const textbox = (pane: HTMLElement) =>
		within(pane).getByRole("textbox", { name: "Message" });
	const sendButton = (pane: HTMLElement) =>
		within(pane).getByRole("button", { name: "Send" });
	const attach = (pane: HTMLElement) =>
		userEvent.upload(within(pane).getByLabelText("Files to attach"), png);
	const attached = (pane: HTMLElement) =>
		within(pane).queryByRole("list", { name: "Attachments to send" });
	const askAbout = async (id: string) => {
		selectText(await findReply(mainThread, id), `Reply ${id}`);
		await ask();
		return askDialog();
	};

	it.each([
		["without an open aside", "/c/c1"],
		["beside an open aside", "/c/c1?aside=xa1"],
	])(
		"keeps the text and files of a new aside %s, which can then be sent",
		async (_, path) => {
			const { router, posts } = await setup(path);
			const dialog = await askAbout("a2");
			await userEvent.clear(textbox(dialog));
			await userEvent.type(textbox(dialog), "Why?");
			await attach(dialog);
			await waitFor(() => expect(sendButton(dialog)).toBeEnabled());
			await userEvent.click(textbox(dialog));

			for (const [wide, typed] of [
				[false, " Tell"],
				[true, " me"],
			] as const) {
				setWide(wide);
				expect(screen.getAllByRole("dialog")).toEqual([dialog]);
				expect(textbox(dialog)).toHaveFocus();
				expect(attached(dialog)).toHaveTextContent("shot.png");
				await userEvent.type(textbox(dialog), typed);
			}
			expect(textbox(dialog)).toHaveValue("Why? Tell me");
			expect(sessionStorage.length).toBe(0);

			await userEvent.click(sendButton(dialog));
			await waitFor(() =>
				expect(router.state.location.search).toEqual({ aside: "ya1" }),
			);
			expect(posts().map((r) => r.body)).toEqual([
				expect.objectContaining({
					parentId: "a2",
					message: {
						role: "user",
						aside: { quote: "Reply a2" },
						content: [shot, { type: "text", text: "Why? Tell me" }],
					},
				}),
			]);
			expect(textbox(asidePane())).toHaveValue("");
			expect(attached(asidePane())).toBeNull();
		},
	);

	it("attaches a file still being uploaded", async () => {
		const gate = deferred();
		await setup("/c/c1?aside=xa1", { uploads: gate.promise });
		await attach(asidePane());
		setWide(false);
		expect(within(sheet()).getByLabelText("Uploading")).toBeInTheDocument();
		expect(sendButton(sheet())).toBeDisabled();
		gate.resolve();
		await waitFor(() => expect(sendButton(sheet())).toBeEnabled());
		expect(within(sheet()).queryByLabelText("Uploading")).toBeNull();
		expect(attached(sheet())).toHaveTextContent("shot.png");
	});

	it("does not send a message again while it is being sent", async () => {
		const gate = deferred();
		const { router, posts } = await setup("/c/c1?aside=xa1", {
			posts: gate.promise,
			created: [
				message.user("xu2", { parentId: "xa1", text: "More", createdAt: 9 }),
				message.reply("xa2", { parentId: "xu2", createdAt: 10 }),
			],
		});
		await userEvent.type(textbox(asidePane()), "More");
		await userEvent.click(sendButton(asidePane()));
		await waitFor(() => expect(posts()).toHaveLength(1));
		setWide(false);
		expect(sendButton(sheet())).toBeDisabled();
		gate.resolve();
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa2" }),
		);
		await waitFor(() => expect(textbox(sheet())).toHaveValue(""));
		expect(textbox(sheet())).not.toHaveAttribute("readonly");
		expect(posts()).toHaveLength(1);
	});

	it("shows an aside sent from the dialog in the sheet once narrow", async () => {
		const gate = deferred();
		const { posts } = await setup("/c/c1", { posts: gate.promise });
		const dialog = await askAbout("a2");
		await userEvent.click(sendButton(dialog));
		await waitFor(() => expect(posts()).toHaveLength(1));
		setWide(false);
		expect(sendButton(dialog)).toBeDisabled();
		gate.resolve();
		expect(await screen.findByText("Why?")).toBeInTheDocument();
		expect(screen.getAllByRole("dialog")).toEqual([sheet()]);
		expect(textbox(sheet())).toHaveValue("");
		expect(posts()).toHaveLength(1);
	});

	it("starts another new aside without the text and files of the last one", async () => {
		const gate = deferred();
		await setup("/c/c1", { uploads: gate.promise });
		const first = await askAbout("a1");
		await userEvent.type(textbox(first), " more");
		await attach(first);
		await userEvent.keyboard("{Escape}");
		await answerUnsaved("Discard changes");
		const second = await askAbout("a2");
		expect(textbox(second)).toHaveValue(
			"> Reply a2\n\nここについて詳しく説明して",
		);
		expect(textbox(second)).toHaveFocus();
		expect(attached(second)).toBeNull();
		gate.resolve();
		await settle();
		expect(attached(second)).toBeNull();
	});

	describe("while a message of the aside is edited", () => {
		const notes = {
			type: "file" as const,
			blobHash: "b".repeat(64),
			mediaType: "text/plain",
			filename: "notes.txt",
		};
		// The aside goes on with a question that has a file.
		const messages = [
			...base(),
			message.user("xu2", {
				parentId: "xa1",
				content: [notes, { type: "text", text: "Go on" }],
				createdAt: 7,
			}),
			message.reply("xa2", { parentId: "xu2", createdAt: 8 }),
		];
		const created = [
			message.user("xu3", { parentId: "xa1", text: "Edited", createdAt: 9 }),
			message.reply("xa3", {
				parentId: "xu3",
				createdAt: 10,
				generation: { status: "running" },
			}),
		];
		const pane = () =>
			screen.queryByRole("dialog", { name: "Aside" }) ?? asidePane();
		const article = (id: string) => {
			const found = pane().querySelector<HTMLElement>(
				`article[data-message-id="${id}"]`,
			);
			if (found === null) throw new Error(`no message ${id}`);
			return within(found);
		};
		const edit = (id: string) =>
			userEvent.click(article(id).getByRole("button", { name: "Edit" }));
		const editor = () =>
			within(pane()).getByRole("textbox", { name: "Edit message" });
		const files = () =>
			within(pane()).queryByRole("list", { name: "Attachments to send" });

		it("keeps its text and files, which can then be sent", async () => {
			const { router, posts } = await setup("/c/c1?aside=xa2", {
				messages,
				created,
			});
			await screen.findByRole("complementary", { name: "Aside" });
			await edit("xu2");
			await userEvent.type(editor(), " please");
			await userEvent.upload(
				article("xu2").getByLabelText("Files to attach"),
				png,
			);
			await waitFor(() => expect(files()).toHaveTextContent("shot.png"));

			setWide(false);
			expect(sheet()).toBeInTheDocument();
			expect(editor()).toHaveValue("Go on please");
			expect(editor()).toHaveFocus();
			await userEvent.click(
				within(sheet()).getByRole("button", { name: "Remove notes.txt" }),
			);
			setWide(true);
			expect(editor()).toHaveValue("Go on please");
			expect(files()).toHaveTextContent("shot.png");
			expect(files()).not.toHaveTextContent("notes.txt");

			await userEvent.click(
				article("xu2").getByRole("button", { name: "Send" }),
			);
			await waitFor(() =>
				expect(router.state.location.search).toEqual({ aside: "xa3" }),
			);
			expect(posts().map((r) => r.body)).toEqual([
				expect.objectContaining({
					parentId: "xa1",
					message: {
						role: "user",
						content: [shot, { type: "text", text: "Go on please" }],
					},
				}),
			]);
			expect(
				within(pane()).queryByRole("textbox", { name: "Edit message" }),
			).toBeNull();
		});

		it("attaches a file still being uploaded", async () => {
			const gate = deferred();
			await setup("/c/c1?aside=xa2", { messages, uploads: gate.promise });
			await screen.findByRole("complementary", { name: "Aside" });
			await edit("xu2");
			await userEvent.upload(
				article("xu2").getByLabelText("Files to attach"),
				png,
			);
			setWide(false);
			const send = article("xu2").getByRole("button", { name: "Send" });
			expect(within(sheet()).getByLabelText("Uploading")).toBeInTheDocument();
			expect(send).toBeDisabled();
			gate.resolve();
			await waitFor(() => expect(send).toBeEnabled());
			expect(files()).toHaveTextContent("shot.png");
		});

		it("starts every edit from the text and files of its message", async () => {
			const gate = deferred();
			await setup("/c/c1?aside=xa2", { messages, uploads: gate.promise });
			await screen.findByRole("complementary", { name: "Aside" });
			await edit("x1");
			expect(editor()).toHaveValue("Explain x1");
			expect(files()).toBeNull();
			await userEvent.type(editor(), " changed");
			await userEvent.upload(
				article("x1").getByLabelText("Files to attach"),
				png,
			);

			await edit("xu2");
			await answerUnsaved("Discard changes");
			expect(editor()).toHaveValue("Go on");
			expect(files()).toHaveTextContent("notes.txt");
			gate.resolve();
			await settle();
			expect(files()).not.toHaveTextContent("shot.png");
			await userEvent.type(editor(), " changed");
			await userEvent.click(
				article("xu2").getByRole("button", { name: "Remove notes.txt" }),
			);

			await userEvent.click(
				article("xu2").getByRole("button", { name: "Cancel" }),
			);
			await answerUnsaved("Discard changes");
			await edit("xu2");
			expect(editor()).toHaveValue("Go on");
			expect(files()).toHaveTextContent("notes.txt");
		});

		it("does not open an emptied editor after an edit was sent from another aside", async () => {
			const gate = deferred();
			const another = message.user("z1", {
				parentId: "a2",
				text: "Another aside",
				createdAt: 11,
				aside: { quote: "Reply a2" },
			});
			const { router, posts } = await setup("/c/c1", {
				messages: [...messages, another],
				created,
				posts: gate.promise,
			});
			// As the browser's history does, not the pane.
			const show = (aside: string) =>
				act(() =>
					router.navigate({
						to: "/c/$conversationId",
						params: { conversationId: "c1" },
						search: { aside },
					}),
				);
			await show("xa2");
			await screen.findByRole("complementary", { name: "Aside" });
			await edit("xu2");
			await userEvent.type(editor(), " please");
			await userEvent.click(
				article("xu2").getByRole("button", { name: "Send" }),
			);
			await waitFor(() => expect(posts()).toHaveLength(1));
			await show("z1");
			expect(await screen.findByText("Another aside")).toBeInTheDocument();
			gate.resolve();
			await settle();
			await show("xa2");
			expect(await within(pane()).findByText("Go on")).toBeInTheDocument();
			expect(
				within(pane()).queryByRole("textbox", { name: "Edit message" }),
			).toBeNull();
		});
	});

	it("does not open the sheet over a dialog", async () => {
		await setup("/c/c1?aside=xa1");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.click(
			within(pane).getByRole("button", { name: "Regenerate" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate with changes…" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Regenerate with changes",
		});
		setWide(false);
		expect(screen.getAllByRole("dialog")).toEqual([dialog]);
		await userEvent.keyboard("{Escape}");
		expect(sheet()).toBeInTheDocument();
		expect(dialog).not.toBeInTheDocument();
	});
});

const TOUCH = {
	button: 0,
	pointerId: 2,
	pointerType: "touch",
	isPrimary: true,
};

describe("Ask on selections", () => {
	beforeEach(() => {
		streams.reset();
		stubWidth(true);
	});

	afterEach(() => {
		document.getSelection()?.removeAllRanges();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("is not shown for reasoning, user messages or selections across messages", async () => {
		const messages = base().map((message) =>
			message.id === "a2"
				? {
						...message,
						content: [
							{ type: "reasoning" as const, text: "Thinking hard" },
							{ type: "text" as const, text: "The answer" },
						],
					}
				: message,
		);
		mockApi(asideApi(messages).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");
		await userEvent.click(
			within(reply).getByRole("button", { name: /Reasoning/ }),
		);

		selectText(reply, "Thinking");
		await settle();
		expect(askButton()).toBeNull();

		selectText(await findReply(mainThread, "u2"), "Follow-up");
		await settle();
		expect(askButton()).toBeNull();

		selectText(mainThread(), "Reply a1", "The answer");
		await settle();
		expect(askButton()).toBeNull();

		selectText(reply, "answer");
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();

		// Collapsing the selection hides it.
		document.getSelection()?.collapseToStart();
		await waitFor(() => expect(askButton()).toBeNull());
	});

	it("is not shown while a reply is being generated, but is for failed ones", async () => {
		const streaming = base().map((m) =>
			m.id === "a2"
				? message.reply("a2", {
						parentId: "u2",
						text: "Partial answer",
						createdAt: 4,
						generation: { status: "running" },
					})
				: m,
		);
		mockApi(asideApi(streaming).routes);
		const { unmount } = await renderApp("/c/c1");
		selectText(await findReply(mainThread, "a2"), "Partial");
		await settle();
		expect(askButton()).toBeNull();
		unmount();

		const failed = base().map(
			(message): Message =>
				message.id === "a2" && message.generation !== null
					? {
							...message,
							content: [{ type: "text", text: "Partial answer" }],
							generation: {
								...message.generation,
								status: "error",
								error: { code: "provider_error", message: "Failed" },
							},
						}
					: message,
		);
		mockApi(asideApi(failed).routes);
		await renderApp("/c/c1");
		selectText(await findReply(mainThread, "a2"), "Partial");
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();
	});

	it("replaces the open aside with a nested one sent from a reply in it", async () => {
		const api = asideApi(base(), [
			message.user("n1", {
				parentId: "xa1",
				text: "Inner?",
				createdAt: 8,
				aside: { quote: "xa1" },
			}),
			message.reply("na1", {
				parentId: "n1",
				createdAt: 8,
				generation: { status: "running" },
			}),
		]);
		const requests = mockApi(api.routes).requests;
		const { router } = await renderApp("/c/c1?aside=xa1");
		await screen.findByRole("complementary", { name: "Aside" });
		selectText(await findReply(asidePane, "xa1"), "xa1");
		const textbox = await ask();
		expect(textbox).toHaveValue("> xa1\n\nここについて詳しく説明して");
		expect(screen.getByText("Reply xa1")).toBeInTheDocument();
		await userEvent.clear(textbox);
		await userEvent.type(textbox, "Inner?");
		await userEvent.click(
			within(askDialog()).getByRole("button", { name: "Send" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "na1" }),
		);
		expect(within(asidePane()).getByText("Inner?")).toBeInTheDocument();
		expect(
			within(asidePane()).getByRole("button", {
				name: "Back to the outer aside",
			}),
		).toBeInTheDocument();
		expect(requests.find((r) => r.method === "POST")?.body).toMatchObject({
			parentId: "xa1",
			message: { aside: { quote: "xa1" } },
		});
	});

	it("waits for the pointer to be released while selecting with it", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");

		fireEvent.pointerDown(reply, { button: 0 });
		selectText(reply, "Reply");
		await settle();
		expect(askButton()).toBeNull();
		fireEvent.pointerUp(reply, { button: 0 });
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();

		// Pressing again hides it until the release.
		fireEvent.pointerDown(reply, { button: 0 });
		await waitFor(() => expect(askButton()).toBeNull());
		selectText(reply, "a2");
		await settle();
		expect(askButton()).toBeNull();
		fireEvent.pointerCancel(reply);
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();

		// Released outside of the window.
		fireEvent.pointerDown(reply, { button: 0 });
		selectText(reply, "Reply");
		await settle();
		expect(askButton()).toBeNull();
		fireEvent.pointerUp(window, { button: 0 });
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();

		// The window losing the focus ends the selection too.
		fireEvent.pointerDown(reply, { button: 0 });
		selectText(reply, "a2");
		await settle();
		expect(askButton()).toBeNull();
		fireEvent.blur(window);
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();
	});

	it("is shown at once for selections made without a pointer", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");

		// A secondary button press does not start a selection.
		fireEvent.pointerDown(reply, { button: 2 });
		selectText(reply, "Reply");
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();
	});

	it("opens the dialog when the button is pressed after selecting with a pointer", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");

		fireEvent.pointerDown(reply, { button: 0 });
		selectText(reply, "Reply");
		fireEvent.pointerUp(reply, { button: 0 });
		// Pointer down, pointer up and click on the button.
		expect(await ask()).toHaveValue("> Reply\n\nここについて詳しく説明して");
	});

	it("is shown once the selection settles when the end of a touch goes unnoticed", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");

		fireEvent.pointerDown(reply, TOUCH);
		selectText(reply, "Reply");
		await settle();
		expect(askButton()).toBeNull();
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();

		// Hidden again while the selection is changed with its handles.
		selectText(reply, "Reply a2");
		await waitFor(() => expect(askButton()).toBeNull());
		expect(await ask()).toHaveValue("> Reply a2\n\nここについて詳しく説明して");
	});

	it("comes back after an unnoticed touch that left the selection as it was", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");
		selectText(reply, "Reply");
		await screen.findByRole("button", { name: "Ask" });

		fireEvent.pointerDown(reply, TOUCH);
		await waitFor(() => expect(askButton()).toBeNull());
		expect(await screen.findByRole("button", { name: "Ask" })).toBeEnabled();
	});

	it("stays hidden while a mouse is pressed, however long the selection rests", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");

		vi.useFakeTimers();
		try {
			fireEvent.pointerDown(reply, { button: 0, pointerType: "mouse" });
			selectText(reply, "Reply");
			await act(() => vi.advanceTimersByTimeAsync(5_000));
			expect(askButton()).toBeNull();
			fireEvent.pointerUp(reply, { button: 0, pointerType: "mouse" });
			expect(askButton()).toBeEnabled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("goes with the selection when a touch taps elsewhere", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");
		fireEvent.pointerDown(reply, TOUCH);
		selectText(reply, "Reply");
		fireEvent.pointerUp(reply, TOUCH);
		const ask = await screen.findByRole("button", { name: "Ask" });

		// A tap on the button keeps the selection.
		fireEvent.pointerDown(ask, TOUCH);
		fireEvent.pointerUp(ask, TOUCH);
		expect(document.getSelection()?.toString()).toBe("Reply");
		expect(askButton()).toBeEnabled();

		const other = await findReply(mainThread, "a1");
		fireEvent.pointerDown(other, TOUCH);
		fireEvent.pointerUp(other, TOUCH);
		expect(document.getSelection()?.isCollapsed).toBe(true);
		await settle();
		expect(askButton()).toBeNull();
	});

	it("is disabled for selections longer than the quote limit", async () => {
		const long = "word ".repeat(2001).trim();
		mockApi(asideApi(withReply(base(), "a2", long)).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");
		const text = textNode(reply, "word");
		const range = document.createRange();
		range.selectNodeContents(text);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);

		const ask = await screen.findByRole("button", { name: "Ask" });
		expect(ask).toBeDisabled();
		expect(
			screen.getByText("Too long to ask about (10,004 / 10,000 characters)"),
		).toBeInTheDocument();
	});

	it("works in the pane shown over the main thread", async () => {
		stubWidth(false);
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1?aside=xa1");
		const sheet = await screen.findByRole("dialog", { name: "Aside" });
		const reply = within(sheet).getByText("Reply xa1").closest("article");
		if (!(reply instanceof HTMLElement)) throw new Error("no reply");
		selectText(reply, "Reply");
		const textbox = await ask();
		expect(textbox).toHaveValue("> Reply\n\nここについて詳しく説明して");
		expect(textbox).toHaveFocus();
		expect(sheet).toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
		expect(queryAskDialog()).toBeNull();
		expect(screen.getByRole("dialog", { name: "Aside" })).toBe(sheet);
	});
});

describe("marks on the parts asked about", () => {
	beforeEach(() => {
		streams.reset();
		stubWidth(true);
	});

	afterEach(() => {
		document.getSelection()?.removeAllRanges();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const quoted = () =>
		withReply(base(), "a1", "Reply a1 explains the quote in detail.");

	it("marks the quote of an aside in its reply and opens the aside from it", async () => {
		mockApi(asideApi(quoted()).routes);
		const { router } = await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a1");
		const mark = within(reply).getByRole("button", {
			name: "Aside: the quote",
		});
		expect(mark.tagName).toBe("MARK");
		expect(mark).toHaveTextContent(/^the quote$/);

		await userEvent.click(mark);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xa1" }),
		);
		expect(within(asidePane()).getByText("Reply xa1")).toBeInTheDocument();
	});

	it("opens the newest branch of the quote from the keyboard", async () => {
		const messages = [
			...quoted(),
			message.user("x2", {
				parentId: "a1",
				text: "Explain x2",
				createdAt: 7,
				aside: { quote: "the quote" },
			}),
			message.reply("xb1", { parentId: "x2", createdAt: 8 }),
		];
		mockApi(asideApi(messages).routes);
		const { router } = await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a1");
		within(reply).getByRole("button", { name: "Aside: the quote" }).focus();
		await userEvent.keyboard("{Enter}");
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "xb1" }),
		);
	});

	it("does not mark an aside whose quote is not in the reply", async () => {
		mockApi(asideApi(base()).routes);
		await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a1");
		expect(reply.querySelector("mark")).toBeNull();
		expect(within(reply).queryByRole("button", { name: /^Aside:/ })).toBeNull();
		expect(
			within(reply).getByRole("button", { name: "1 aside" }),
		).toBeInTheDocument();
	});

	it("marks a nested aside in a reply in the pane", async () => {
		const messages = [
			...base(),
			message.user("n1", {
				parentId: "xa1",
				text: "Inner",
				createdAt: 7,
				aside: { quote: "xa1" },
			}),
			message.reply("na1", { parentId: "n1", createdAt: 8 }),
		];
		mockApi(asideApi(messages).routes);
		const { router } = await renderApp("/c/c1?aside=xa1");
		await screen.findByRole("complementary", { name: "Aside" });
		const reply = await findReply(asidePane, "xa1");
		await userEvent.click(
			within(reply).getByRole("button", { name: "Aside: xa1" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "na1" }),
		);
		expect(within(asidePane()).getByText("Inner")).toBeInTheDocument();
	});

	it("does not open the aside on a click while text is selected", async () => {
		mockApi(asideApi(quoted()).routes);
		const { router } = await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a1");
		const mark = within(reply).getByRole("button", {
			name: "Aside: the quote",
		});

		selectText(reply, "explains", "quote");
		await userEvent.click(mark);
		selectText(reply, "quote");
		fireEvent.click(mark);
		await settle();
		expect(router.state.location.search).toEqual({});
		expect(screen.queryByRole("complementary", { name: "Aside" })).toBeNull();
	});

	it("marks the quote of an aside sent from Ask in its reply", async () => {
		const messages = withReply(base(), "a2", "Reply a2 with some words here.");
		const api = asideApi(messages, [
			message.user("y1", {
				parentId: "a2",
				text: "Why?",
				createdAt: 8,
				aside: { quote: "some words" },
			}),
			message.reply("ya1", { parentId: "y1", createdAt: 8 }),
		]);
		mockApi(api.routes);
		const { router } = await renderApp("/c/c1");
		const reply = await findReply(mainThread, "a2");
		expect(reply.querySelector("mark")).toBeNull();

		selectText(reply, "some words");
		const textbox = await ask();
		await userEvent.clear(textbox);
		await userEvent.type(textbox, "Why?");
		await userEvent.click(
			within(askDialog()).getByRole("button", { name: "Send" }),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "ya1" }),
		);

		const mark = await within(await findReply(mainThread, "a2")).findByRole(
			"button",
			{ name: "Aside: some words" },
		);
		expect(mark).toHaveTextContent(/^some words$/);
	});
});
