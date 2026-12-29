import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../api/types.ts";
import { conversation, message } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import {
	answerUnsaved,
	deferred,
	mockApi,
	Reply,
	renderApp,
	UNSAVED_QUESTION,
} from "../../test-utils.tsx";

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

// u1 ─┬ a1 ─ u2 ─┬ a2 (active) ─ z1 [Reply a2] ─ za1
//     │          └ a2b
//     ├ a1b
//     └ (under a1) x1 [Reply a1] ─ xa1 ─ xu2 ─ xa2 ─ n1 [Reply xa2] ─ na1
//                  x2 [Reply a1]
const MESSAGES: Message[] = [
	message.user("u1", { createdAt: 1 }),
	message.reply("a1b", { parentId: "u1", text: "Reply a1b", createdAt: 2 }),
	message.reply("a1", { parentId: "u1", text: "Reply a1", createdAt: 3 }),
	message.user("u2", { parentId: "a1", createdAt: 4 }),
	message.reply("a2b", { parentId: "u2", text: "Reply a2b", createdAt: 5 }),
	message.reply("a2", { parentId: "u2", text: "Reply a2", createdAt: 6 }),
	message.user("x1", {
		parentId: "a1",
		createdAt: 7,
		aside: { quote: "Reply a1" },
	}),
	message.reply("xa1", { parentId: "x1", text: "Reply xa1", createdAt: 8 }),
	message.user("x2", {
		parentId: "a1",
		createdAt: 9,
		aside: { quote: "Reply a1" },
	}),
	message.user("xu2", { parentId: "xa1", createdAt: 10 }),
	message.reply("xa2", { parentId: "xu2", text: "Reply xa2", createdAt: 11 }),
	message.user("n1", {
		parentId: "xa2",
		createdAt: 12,
		aside: { quote: "Reply xa2" },
	}),
	message.reply("na1", { parentId: "n1", text: "Reply na1", createdAt: 13 }),
	message.user("z1", {
		parentId: "a2",
		createdAt: 14,
		aside: { quote: "Reply a2" },
	}),
	message.reply("za1", { parentId: "z1", text: "Reply za1", createdAt: 15 }),
];

const PRESETS = [
	{ id: "p1", name: "One", settings: { provider: "p", model: "m1" } },
	{ id: "p2", name: "Two", settings: { provider: "p", model: "m2" } },
];

const notes = new File(["My notes"], "notes.txt", { type: "text/plain" });

type Options = {
	uploads?: Promise<void>;
	// What posts add, or their failure.
	created?: Message[] | Reply;
	posts?: Promise<void>;
	deletion?: Reply;
};

async function setup(
	path: string,
	{ uploads, created = [], posts, deletion }: Options = {},
) {
	let detail = conversation.detail("c1", {
		title: "Asides",
		activeLeafId: "a2",
		messages: MESSAGES,
	});
	const { requests } = mockApi([
		[
			"GET",
			/^\/api\/conversations$/,
			() => ({
				items: detail.deletedAt === null ? [detail] : [],
				nextCursor: null,
			}),
		],
		["GET", /^\/api\/conversations\/c1$/, () => detail],
		[
			"DELETE",
			/^\/api\/conversations\/c1$/,
			() => {
				if (deletion !== undefined) return deletion;
				detail = { ...detail, deletedAt: Date.now() };
				return detail;
			},
		],
		[
			"PATCH",
			/^\/api\/conversations\/c1$/,
			({ body }) => {
				detail = Object.assign({}, detail, body);
				return detail;
			},
		],
		[
			"GET",
			/^\/api\/conversations\/c1\/effective-settings$/,
			() => ({
				settings: { provider: "p", model: "m1", presetId: "p1" },
				source: { type: "default-preset", presetId: "p1" },
			}),
		],
		["GET", /^\/api\/presets$/, () => PRESETS],
		["GET", /^\/api\/providers$/, () => []],
		[
			"POST",
			/^\/api\/blobs$/,
			async () => {
				await uploads;
				return {
					hash: "b".repeat(64),
					mediaType: "text/plain",
					size: 8,
					filename: "notes.txt",
				};
			},
		],
		[
			"POST",
			/^\/api\/conversations\/c1\/messages$/,
			async () => {
				await posts;
				if (created instanceof Reply) return created;
				detail = { ...detail, messages: [...detail.messages, ...created] };
				const reply = created.find((m) => m.role === "assistant");
				return {
					messages: created,
					generation: reply && { id: `g-${reply.id}`, messageId: reply.id },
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

type App = Awaited<ReturnType<typeof setup>>;

const mainThread = () => screen.getByRole("region", { name: "Main thread" });
const asidePane = () => screen.getByRole("complementary", { name: "Aside" });
const queryPane = () => screen.queryByRole("complementary", { name: "Aside" });
const question = () => screen.queryByRole("dialog", { name: UNSAVED_QUESTION });
const click = (scope: HTMLElement, name: string) =>
	userEvent.click(within(scope).getByRole("button", { name }));

async function findArticle(id: string): Promise<HTMLElement> {
	return waitFor(() => {
		const article = document.querySelector<HTMLElement>(
			`article[data-message-id="${id}"]`,
		);
		if (article === null) throw new Error(`no message ${id}`);
		return article;
	});
}

const editorIn = (scope: HTMLElement) =>
	within(scope).queryByRole("textbox", { name: "Edit message" });

async function edit(id: string, typed?: string): Promise<HTMLElement> {
	const article = await findArticle(id);
	await click(article, "Edit");
	const editor = await within(article).findByRole("textbox", {
		name: "Edit message",
	});
	if (typed !== undefined) await userEvent.type(editor, typed);
	return editor;
}

const composerOf = (scope: HTMLElement) =>
	within(scope).getByRole("textbox", { name: "Message" });

async function ask(id: string) {
	const text = within(await findArticle(id)).getByText(`Reply ${id}`);
	document.getSelection()?.selectAllChildren(text);
	await userEvent.click(await screen.findByRole("button", { name: "Ask" }));
}

async function openListedAside(replyId: string) {
	await click(await findArticle(replyId), "1 aside");
	await userEvent.click(await screen.findByRole("menuitem"));
}

// As a link or the browser's history does. The navigation is not over while the
// user is asked about it.
const goTo = (router: App["router"], href: string) =>
	act(async () => router.history.push(href));

const shown = (id: string) => () =>
	expect(
		asidePane().querySelector(`article[data-message-id="${id}"]`),
	).not.toBeNull();
const askDialog = () => screen.getByRole("dialog", { name: "New aside" });
const queryAskDialog = () =>
	screen.queryByRole("dialog", { name: "New aside" });
const newAside = (id: string) => () =>
	expect(composerOf(askDialog())).toHaveValue(
		`> Reply ${id}\n\nここについて詳しく説明して`,
	);

type Way = {
	way: string;
	leave: (app: App) => Promise<unknown>;
	// What is shown once it has been done.
	done: () => void;
};

// Does `leave` twice, going on with the edit the first time.
async function expectAsked(
	app: App,
	{ leave, done }: Way,
	target: string,
	expectKept: () => void,
) {
	const { href } = app.router.state.location;
	await leave(app);
	expect(
		await screen.findByRole("dialog", { name: UNSAVED_QUESTION }),
	).toHaveTextContent(`Your changes to ${target} have not been saved.`);
	await answerUnsaved("Keep editing");
	expect(app.router.state.location.href).toBe(href);
	expectKept();
	await leave(app);
	await answerUnsaved("Discard changes");
	await waitFor(done);
	expect(question()).toBeNull();
}

async function expectNotAsked(app: App, { leave, done }: Way) {
	await leave(app);
	await waitFor(done);
	expect(question()).toBeNull();
}

beforeEach(() => {
	streams.reset();
	const { matchMedia } = window;
	vi.stubGlobal("matchMedia", (query: string) =>
		Object.assign(matchMedia(query), { matches: true }),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const homePage: Way = {
	way: "another page is opened",
	leave: ({ router }) => goTo(router, "/"),
	done: () =>
		expect(
			screen.getByRole("heading", { name: "New chat" }),
		).toBeInTheDocument(),
};

describe("an edit on the main thread", () => {
	const noEditor = () => expect(editorIn(mainThread())).toBeNull();
	const WAYS: Way[] = [
		{
			way: "Cancel is pressed",
			leave: () => click(mainThread(), "Cancel"),
			done: noEditor,
		},
		{
			way: "Escape is pressed",
			leave: () => userEvent.keyboard("{Escape}"),
			done: noEditor,
		},
		{
			way: "another message is edited",
			leave: async () => click(await findArticle("u1"), "Edit"),
			done: () => expect(editorIn(mainThread())).toHaveValue("Text of u1"),
		},
		{
			way: "a version without the message is shown",
			leave: async () => click(await findArticle("a1"), "Previous version"),
			done: () => {
				expect(screen.getByText("Reply a1b")).toBeInTheDocument();
				noEditor();
			},
		},
		homePage,
	];

	it.each(WAYS)("is asked about before $way", async (way) => {
		const app = await setup("/c/c1");
		const editor = await edit("u2", " changed");
		await expectAsked(app, way, "the edited message", () => {
			expect(editor).toBeInTheDocument();
			expect(editor).toHaveValue("Text of u2 changed");
		});
	});

	it.each(WAYS)("is not asked about before $way if unchanged", async (way) => {
		const app = await setup("/c/c1");
		await edit("u2", "!{Backspace}");
		await expectNotAsked(app, way);
	});

	it("gets the focus back to go on", async () => {
		await setup("/c/c1");
		const editor = await edit("u2", " changed");
		await click(mainThread(), "Cancel");
		await answerUnsaved("Keep editing");
		await waitFor(() => expect(editor).toHaveFocus());
	});

	it("is asked about for its files, also while one is uploaded", async () => {
		const gate = deferred();
		await setup("/c/c1", { uploads: gate.promise });
		await edit("u2");
		await userEvent.upload(
			within(await findArticle("u2")).getByLabelText("Files to attach"),
			notes,
		);
		await click(mainThread(), "Cancel");
		await answerUnsaved("Keep editing");
		gate.resolve();
		await waitFor(() =>
			expect(screen.queryByLabelText("Uploading")).toBeNull(),
		);
		await click(mainThread(), "Cancel");
		await answerUnsaved("Keep editing");
		await click(mainThread(), "Remove notes.txt");
		await click(mainThread(), "Cancel");
		expect(question()).toBeNull();
		noEditor();
	});

	it("stays when a version with the message is shown", async () => {
		await setup("/c/c1");
		const editor = await edit("u2", " changed");
		await click(await findArticle("a2"), "Previous version");
		expect(await screen.findByText("Reply a2b")).toBeInTheDocument();
		expect(question()).toBeNull();
		expect(editor).toBeInTheDocument();
		expect(editor).toHaveValue("Text of u2 changed");
	});

	it("stays while asides are opened and closed", async () => {
		const { router } = await setup("/c/c1");
		const editor = await edit("u2", " changed");
		await openListedAside("a1");
		await waitFor(shown("x1"));
		await ask("a2");
		await waitFor(newAside("a2"));
		await userEvent.keyboard("{Escape}");
		await click(asidePane(), "Close aside");
		await goTo(router, "/c/c1?aside=za1");
		await waitFor(shown("z1"));
		await goTo(router, "/c/c1");
		await waitFor(() => expect(queryPane()).toBeNull());
		expect(question()).toBeNull();
		expect(editor).toBeInTheDocument();
		expect(editor).toHaveValue("Text of u2 changed");
	});

	it("stays when a message is sent from the composer", async () => {
		const { posts } = await setup("/c/c1", {
			created: [
				message.user("u3", { parentId: "a2", createdAt: 20 }),
				message.reply("a3", { parentId: "u3", createdAt: 21 }),
			],
		});
		const editor = await edit("u2", " changed");
		await userEvent.type(composerOf(mainThread()), "Next{Meta>}{Enter}{/Meta}");
		expect(await screen.findByText("Text of u3")).toBeInTheDocument();
		await waitFor(() => expect(composerOf(mainThread())).toHaveValue(""));
		expect(posts()).toHaveLength(1);
		expect(editor).toBeInTheDocument();
		expect(editor).toHaveValue("Text of u2 changed");
		expect(question()).toBeNull();
	});

	it("comes back with its message when an earlier reply was regenerated", async () => {
		const { queryClient } = await setup("/c/c1", {
			created: [
				message.reply("a1c", {
					parentId: "u1",
					text: "Reply a1c",
					createdAt: 20,
				}),
			],
		});
		await edit("u2", " changed");
		await click(await findArticle("a1"), "Regenerate");
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Regenerate" }),
		);
		expect(await screen.findByText("Reply a1c")).toBeInTheDocument();
		await waitFor(() => expect(queryClient.isMutating()).toBe(0));
		noEditor();
		await click(await findArticle("a1c"), "Previous version");
		expect(question()).toBeNull();
		await findArticle("u2");
		expect(editorIn(mainThread())).toHaveValue("Text of u2 changed");
	});

	it("can be left while it is sent, and is asked about after a failure", async () => {
		const gate = deferred();
		const { posts, queryClient } = await setup("/c/c1", {
			posts: gate.promise,
			created: new Reply(400, {
				error: { code: "bad_request", message: "Refused" },
			}),
		});
		const editor = await edit("u2", " changed");
		await click(await findArticle("u2"), "Send");
		await waitFor(() => expect(posts()).toHaveLength(1));
		const unload = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(unload);
		expect(unload.defaultPrevented).toBe(false);
		gate.resolve();
		await waitFor(() => expect(queryClient.isMutating()).toBe(0));
		await click(mainThread(), "Cancel");
		await answerUnsaved("Keep editing");
		expect(editor).toHaveValue("Text of u2 changed");
	});
});

const closePane: Way = {
	way: "the pane is closed",
	leave: () => click(asidePane(), "Close aside"),
	done: () => expect(queryPane()).toBeNull(),
};
const listedAside: Way = {
	way: "another aside is opened",
	leave: () => openListedAside("a2"),
	done: shown("z1"),
};
const newAsideAsked: Way = {
	way: "a new aside is opened",
	leave: () => ask("a2"),
	done: newAside("a2"),
};

describe("an edit in an aside", () => {
	const WAYS: Way[] = [
		{
			way: "Cancel is pressed",
			leave: () => click(asidePane(), "Cancel"),
			done: () => expect(editorIn(asidePane())).toBeNull(),
		},
		{
			way: "another message is edited",
			leave: async () => click(await findArticle("x1"), "Edit"),
			done: () => expect(editorIn(asidePane())).toHaveValue("Text of x1"),
		},
		{
			way: "a version without the message is shown",
			leave: async () => click(await findArticle("x1"), "Next version"),
			done: () => {
				shown("x2")();
				expect(editorIn(asidePane())).toBeNull();
			},
		},
		closePane,
		listedAside,
		newAsideAsked,
		{
			way: "the URL no longer has an aside",
			leave: ({ router }) => goTo(router, "/c/c1"),
			done: () => expect(queryPane()).toBeNull(),
		},
		homePage,
	];

	async function openEdit(typed: string) {
		const app = await setup("/c/c1?aside=xa2");
		await screen.findByRole("complementary", { name: "Aside" });
		return { app, editor: await edit("xu2", typed) };
	}

	it.each(WAYS)("is asked about before $way", async (way) => {
		const { app, editor } = await openEdit(" changed");
		await expectAsked(app, way, "the edited message in the aside", () => {
			expect(asidePane()).toContainElement(editor);
			expect(editor).toHaveValue("Text of xu2 changed");
		});
	});

	it.each(WAYS)("is not asked about before $way if unchanged", async (way) => {
		const { app } = await openEdit("!{Backspace}");
		await expectNotAsked(app, way);
	});

	const back: Way = {
		way: "the outer aside is shown",
		leave: () => click(asidePane(), "Back to the outer aside"),
		done: shown("xu2"),
	};

	it.each([
		["is asked about", " changed"],
		["is not asked about if unchanged", ""],
	])("%s before going back to the outer aside", async (_, typed) => {
		const app = await setup("/c/c1?aside=na1");
		await screen.findByRole("complementary", { name: "Aside" });
		const editor = await edit("n1", `${typed}!{Backspace}`);
		if (typed === "") {
			await expectNotAsked(app, back);
			return;
		}
		await expectAsked(app, back, "the edited message in the aside", () =>
			expect(editor).toHaveValue(`Text of n1${typed}`),
		);
	});

	it("is not there again after it was discarded for a navigation", async () => {
		const { app } = await openEdit(" changed");
		await goTo(app.router, "/c/c1");
		await answerUnsaved("Discard changes");
		await waitFor(() => expect(queryPane()).toBeNull());
		await goTo(app.router, "/c/c1?aside=xa2");
		await waitFor(shown("xu2"));
		expect(editorIn(asidePane())).toBeNull();
	});

	it("stays while a navigation shows another aside, and is still asked about", async () => {
		const { app } = await openEdit(" changed");
		await goTo(app.router, "/c/c1?aside=za1");
		await waitFor(shown("z1"));
		expect(question()).toBeNull();
		await goTo(app.router, "/c/c1?aside=xa2");
		await waitFor(shown("xu2"));
		expect(question()).toBeNull();
		expect(editorIn(asidePane())).toHaveValue("Text of xu2 changed");

		await goTo(app.router, "/c/c1?aside=za1");
		await waitFor(shown("z1"));
		await click(asidePane(), "Close aside");
		await answerUnsaved("Keep editing");
		shown("z1")();
	});

	it("stays when a message is sent from the aside's composer", async () => {
		const app = await setup("/c/c1?aside=xa2", {
			created: [
				message.user("xu4", { parentId: "xa2", createdAt: 20 }),
				message.reply("xa4", { parentId: "xu4", createdAt: 21 }),
			],
		});
		await screen.findByRole("complementary", { name: "Aside" });
		const editor = await edit("xu2", " changed");
		await userEvent.type(composerOf(asidePane()), "Next{Meta>}{Enter}{/Meta}");
		await waitFor(() =>
			expect(app.router.state.location.search).toEqual({ aside: "xa4" }),
		);
		shown("xu4")();
		expect(question()).toBeNull();
		expect(editor).toHaveValue("Text of xu2 changed");
	});

	it("is asked about once, with one on the main thread", async () => {
		const { app } = await openEdit(" changed");
		await edit("u2", " changed");
		await goTo(app.router, "/");
		expect(await screen.findAllByRole("dialog")).toHaveLength(1);
		expect(question()).toHaveTextContent(
			"Your changes to the edited message and the edited message in the aside have not been saved.",
		);
		await answerUnsaved("Discard changes");
		await waitFor(homePage.done);
	});

	it("is asked about alone when only the pane is closed", async () => {
		await openEdit(" changed");
		const editor = await edit("u2", " changed");
		await click(asidePane(), "Close aside");
		expect(question()).toHaveTextContent(
			"Your changes to the edited message in the aside have not been saved.",
		);
		await answerUnsaved("Discard changes");
		await waitFor(closePane.done);
		expect(question()).toBeNull();
		expect(editor).toHaveValue("Text of u2 changed");
	});
});

describe("a new aside", () => {
	const closed = () => expect(queryAskDialog()).toBeNull();
	const WAYS: Way[] = [
		{
			way: "the dialog is closed",
			leave: () => click(askDialog(), "Close"),
			done: closed,
		},
		{
			way: "Escape is pressed",
			leave: () => userEvent.keyboard("{Escape}"),
			done: closed,
		},
		{
			...homePage,
			done: () => {
				homePage.done();
				closed();
			},
		},
	];
	const CREATED = [
		message.user("y1", {
			parentId: "a1",
			createdAt: 20,
			aside: { quote: "Reply a1" },
		}),
		message.reply("ya1", { parentId: "y1", createdAt: 21 }),
	];

	async function openAsk(options?: Options, path = "/c/c1") {
		const app = await setup(path, options);
		await ask("a1");
		await waitFor(newAside("a1"));
		return { ...app, composer: composerOf(askDialog()) };
	}

	it.each(WAYS)("is asked about before $way", async (way) => {
		const app = await openAsk();
		await userEvent.type(app.composer, " more");
		await expectAsked(app, way, "the new aside", () =>
			expect(app.composer).toHaveValue(
				"> Reply a1\n\nここについて詳しく説明して more",
			),
		);
	});

	it.each(WAYS)("is not asked about before $way if unchanged", async (way) => {
		const app = await openAsk();
		await userEvent.type(app.composer, "!{Backspace}");
		await expectNotAsked(app, way);
	});

	it("gets the focus back to go on", async () => {
		const { composer } = await openAsk();
		await userEvent.type(composer, " more");
		await click(askDialog(), "Close");
		await answerUnsaved("Keep editing");
		await waitFor(() => expect(composer).toHaveFocus());
	});

	it("is asked about for its files, also while one is uploaded", async () => {
		const gate = deferred();
		await openAsk({ uploads: gate.promise });
		await userEvent.upload(
			within(askDialog()).getByLabelText("Files to attach"),
			notes,
		);
		await click(askDialog(), "Close");
		await answerUnsaved("Keep editing");
		gate.resolve();
		await waitFor(() =>
			expect(screen.queryByLabelText("Uploading")).toBeNull(),
		);
		await click(askDialog(), "Close");
		await answerUnsaved("Keep editing");
		await click(askDialog(), "Remove notes.txt");
		await click(askDialog(), "Close");
		expect(question()).toBeNull();
		closed();
	});

	it("is asked about for its settings", async () => {
		await openAsk();
		const choose = async (name: string) => {
			await userEvent.click(
				await within(askDialog()).findByRole("button", { name: "Preset" }),
			);
			await userEvent.click(await screen.findByRole("menuitem", { name }));
		};
		await choose("Two");
		await click(askDialog(), "Close");
		await answerUnsaved("Keep editing");
		expect(
			within(askDialog()).getByRole("button", { name: "Preset" }),
		).toHaveTextContent("Two");
		await choose("One");
		await click(askDialog(), "Close");
		expect(question()).toBeNull();
		closed();
	});

	it("stays while the URL changes to asides of the conversation and back", async () => {
		const { router, composer } = await openAsk();
		await userEvent.type(composer, " more");
		for (const path of ["/c/c1?aside=za1", "/c/c1?aside=xa1", "/c/c1"]) {
			await goTo(router, path);
			await waitFor(() => expect(router.state.location.href).toBe(path));
			expect(question()).toBeNull();
			expect(composer).toBeInTheDocument();
			expect(composer).toHaveValue(
				"> Reply a1\n\nここについて詳しく説明して more",
			);
		}
	});

	it("leaves the open aside and its unsent message until it is created", async () => {
		const { router } = await setup("/c/c1?aside=xa2");
		await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.type(composerOf(asidePane()), "Unsent");
		const editor = await edit("xu2");
		for (const id of ["a2", "xa1"]) {
			await ask(id);
			await waitFor(newAside(id));
			await userEvent.keyboard("{Escape}");
			closed();
			expect(router.state.location.search).toEqual({ aside: "xa2" });
			shown("xu2")();
			expect(editor).toBeInTheDocument();
			expect(composerOf(asidePane())).toHaveValue("Unsent");
		}
	});

	it("closes an unchanged editor in the pane once it is shown there", async () => {
		const { router } = await setup("/c/c1?aside=xa2", { created: CREATED });
		await screen.findByRole("complementary", { name: "Aside" });
		await edit("xu2");
		await ask("a1");
		await click(askDialog(), "Send");
		await waitFor(shown("y1"));
		await goTo(router, "/c/c1?aside=xa2");
		await waitFor(shown("xu2"));
		expect(editorIn(asidePane())).toBeNull();
	});

	it("is not asked about when it is sent, nor its unsent text once created", async () => {
		const gate = deferred();
		const { router, posts, composer } = await openAsk({
			posts: gate.promise,
			created: CREATED,
		});
		await userEvent.type(composer, " more");
		await click(askDialog(), "Send");
		await waitFor(() => expect(posts()).toHaveLength(1));
		const unload = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(unload);
		expect(unload.defaultPrevented).toBe(false);
		expect(composer).toHaveValue(
			"> Reply a1\n\nここについて詳しく説明して more",
		);
		gate.resolve();
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "ya1" }),
		);
		closed();
		expect(question()).toBeNull();
		await userEvent.type(composerOf(asidePane()), "Unsent");
		await click(asidePane(), "Close aside");
		expect(question()).toBeNull();
		closePane.done();
	});

	const REFUSED = new Reply(400, {
		error: { code: "bad_request", message: "Refused" },
	});

	it("tells of a failure in the dialog, which keeps what was written", async () => {
		const { composer, router } = await openAsk({ created: REFUSED });
		await userEvent.type(composer, " more");
		await userEvent.upload(
			within(askDialog()).getByLabelText("Files to attach"),
			notes,
		);
		const send = within(askDialog()).getByRole("button", { name: "Send" });
		await waitFor(() => expect(send).toBeEnabled());
		await userEvent.click(send);
		expect(await within(askDialog()).findByRole("alert")).toHaveTextContent(
			"Refused",
		);
		expect(screen.queryByText("Could not send the message")).toBeNull();
		expect(composer).toHaveValue(
			"> Reply a1\n\nここについて詳しく説明して more",
		);
		expect(askDialog()).toHaveTextContent("notes.txt");
		expect(send).toBeEnabled();
		expect(router.state.location.search).toEqual({});
		await click(askDialog(), "Close");
		await answerUnsaved("Discard changes");
		closed();
	});

	it("tells of a failure in a toast once the dialog is closed", async () => {
		const gate = deferred();
		const { posts, composer } = await openAsk({
			posts: gate.promise,
			created: REFUSED,
		});
		await userEvent.type(composer, " more");
		await click(askDialog(), "Send");
		await waitFor(() => expect(posts()).toHaveLength(1));
		await click(askDialog(), "Close");
		expect(question()).toBeNull();
		closed();
		gate.resolve();
		expect(
			await screen.findByText("Could not send the message"),
		).toBeInTheDocument();
		expect(screen.getByText("Refused")).toBeInTheDocument();
		closed();
	});
});

describe("deleting the open conversation", () => {
	const deleteFrom = async (menu: string) => {
		await userEvent.click(await screen.findByRole("button", { name: menu }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Delete" }),
		);
	};

	const CHANGES: { change: string; make: () => Promise<unknown> }[] = [
		{ change: "an edited message", make: () => edit("u2", " changed") },
		{
			change: "a file being uploaded",
			make: async () => {
				await userEvent.upload(
					within(mainThread()).getByLabelText("Files to attach"),
					notes,
				);
				expect(await screen.findByLabelText("Uploading")).toBeInTheDocument();
			},
		},
	];
	const MENUS = [
		["header", "Conversation actions"],
		["sidebar", "Actions for Asides"],
	] as const;

	describe.each(MENUS)("from the %s", (_, menu) => {
		it.each(CHANGES)("does not ask about $change", async ({ make }) => {
			const gate = deferred();
			await setup("/c/c1", { uploads: gate.promise });
			await make();
			await deleteFrom(menu);
			await waitFor(homePage.done);
			expect(await screen.findByText("Conversation deleted")).toBeVisible();
			expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
			expect(question()).toBeNull();
			gate.resolve();
		});
	});

	it("keeps the page and the edit when it fails", async () => {
		const { router } = await setup("/c/c1", {
			deletion: new Reply(500, {
				error: { code: "internal", message: "Broken" },
			}),
		});
		const editor = await edit("u2", " changed");
		await deleteFrom("Conversation actions");
		expect(
			await screen.findByText('Could not delete the conversation "Asides"'),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/c/c1");
		expect(question()).toBeNull();
		expect(editor).toBeInTheDocument();
		expect(editor).toHaveValue("Text of u2 changed");
	});
});
