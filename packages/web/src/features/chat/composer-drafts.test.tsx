import type { FilePart, JsonObject } from "@caw/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../api/types.ts";
import { conversation, message, project } from "../../test-fixtures.ts";
import {
	answerUnsaved,
	deferred,
	mockApi,
	Reply,
	renderApp,
	UNSAVED_QUESTION,
} from "../../test-utils.tsx";
import {
	asideDraftKey,
	conversationDraftKey,
	HOME_DRAFT_KEY,
	projectDraftKey,
	updateDraft,
} from "./composer/composer-draft.ts";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const PRESETS = [
	{ id: "p1", name: "One", settings: { provider: "p", model: "m1" } },
	{ id: "p2", name: "Two", settings: { provider: "p", model: "m2" } },
];
const PRESET_TWO = { model: "m2", presetId: "p2" };

const notes = new File(["My notes"], "notes.txt", { type: "text/plain" });
const notesPart: FilePart = {
	type: "file",
	blobHash: "b".repeat(64),
	mediaType: "text/plain",
	filename: "notes.txt",
};

// u1 ─ a1 (active) ┬ x1 [Reply a1] ─ xa1
//                  └ x2 [Reply a1] ─ xa2
const MESSAGES: Message[] = [
	message.user("u1", { createdAt: 1 }),
	message.reply("a1", { parentId: "u1", text: "Reply a1", createdAt: 2 }),
	...["x1", "x2"].flatMap((id, i) => [
		message.user(id, {
			parentId: "a1",
			createdAt: 3 + 2 * i,
			aside: { quote: "Reply a1" },
		}),
		message.reply(id.replace("x", "xa"), {
			parentId: id,
			createdAt: 4 + 2 * i,
		}),
	]),
];

function mockServer({ uploads }: { uploads?: Promise<void> } = {}) {
	const details = new Map(
		["c1", "c2"].map((id) => [
			id,
			conversation.detail(id, { activeLeafId: "a1", messages: MESSAGES }),
		]),
	);
	let created = 0;
	return mockApi([
		[
			"GET",
			/^\/api\/config\/app$/,
			() => ({
				defaultPresetId: "p1",
				titleGeneration: null,
				ui: { submitKey: "mod+enter" },
			}),
		],
		["GET", /^\/api\/presets$/, () => PRESETS],
		["GET", /^\/api\/providers$/, () => []],
		[
			"GET",
			/^\/api\/projects\/(\w+)$/,
			({ params }) => project(`${params[0]}`),
		],
		[
			"GET",
			/^\/api\/conversations\/(\w+)$/,
			({ params }) =>
				details.get(`${params[0]}`) ??
				new Reply(404, { error: { code: "not_found", message: "None" } }),
		],
		[
			"GET",
			/^\/api\/conversations\/\w+\/effective-settings$/,
			() => ({
				settings: { provider: "p", model: "m1", presetId: "p1" },
				source: { type: "preset", presetId: "p1" },
			}),
		],
		[
			"POST",
			/^\/api\/conversations$/,
			() => {
				const detail = conversation.detail("new1");
				details.set("new1", detail);
				return detail;
			},
		],
		[
			"POST",
			/^\/api\/conversations\/(\w+)\/messages$/,
			({ params, body }) => {
				const id = `${params[0]}`;
				const parentId =
					typeof body === "object" &&
					body !== null &&
					"parentId" in body &&
					typeof body.parentId === "string"
						? body.parentId
						: null;
				created += 1;
				const messages = [
					message.user(`s${created}`, {
						parentId,
						text: "Sent",
						createdAt: 100 + created,
						aside:
							parentId === "a1" && JSON.stringify(body).includes('"aside"')
								? { quote: "Reply a1" }
								: null,
					}),
					message.reply(`sa${created}`, {
						parentId: `s${created}`,
						createdAt: 100 + created,
					}),
				];
				const detail = details.get(id);
				if (detail !== undefined) {
					details.set(id, {
						...detail,
						messages: [...detail.messages, ...messages],
					});
				}
				return {
					messages,
					generation: { id: `g-sa${created}`, messageId: `sa${created}` },
				};
			},
		],
		[
			"POST",
			/^\/api\/blobs$/,
			async () => {
				await uploads;
				return {
					hash: notesPart.blobHash,
					mediaType: "text/plain",
					size: 8,
					filename: "notes.txt",
				};
			},
		],
		["HEAD", /^\/api\/blobs\/\w+$/, () => undefined],
	]);
}

type App = Awaited<ReturnType<typeof renderApp>>;

const goTo = (router: App["router"], href: string) =>
	act(async () => router.history.push(href));

const queryPane = () => screen.queryByRole("complementary", { name: "Aside" });

// The form of the composer on the page, or in the aside pane.
async function composerIn(inAside: boolean) {
	return waitFor(() => {
		const scope = inAside ? queryPane() : document.body;
		if (scope === null) throw new Error("no aside");
		const [textbox] = within(scope).getAllByRole("textbox", {
			name: "Message",
		});
		const form = textbox?.closest("form");
		if (textbox == null || form == null) throw new Error("no composer");
		return { textbox, form: within(form) };
	});
}

type Shown = { text: string; files: string[]; preset: string };

const EMPTY: Shown = { text: "", files: [], preset: "One" };

async function expectShown(inAside: boolean, expected: Shown) {
	await waitFor(async () => {
		const { textbox, form } = await composerIn(inAside);
		expect({
			text: textbox instanceof HTMLTextAreaElement ? textbox.value : null,
			files: form
				.queryAllByRole("listitem")
				.map((item) => item.getAttribute("aria-busy") + item.textContent),
			preset: form.getByRole("button", { name: "Preset" }).textContent,
		}).toEqual({
			...expected,
			files: expected.files.map((name) => `false${name}`),
		});
	});
}

async function attach(inAside: boolean) {
	const { form } = await composerIn(inAside);
	await userEvent.upload(form.getByLabelText("Files to attach"), notes);
}

async function choosePreset(inAside: boolean, name: string) {
	const { form } = await composerIn(inAside);
	await userEvent.click(await form.findByRole("button", { name: "Preset" }));
	await userEvent.click(await screen.findByRole("menuitem", { name }));
}

async function write(inAside: boolean, text: string) {
	const { textbox } = await composerIn(inAside);
	await userEvent.type(textbox, text);
	await attach(inAside);
	await choosePreset(inAside, "Two");
	await expectShown(inAside, { text, files: ["notes.txt"], preset: "Two" });
}

async function send(inAside: boolean) {
	const { form } = await composerIn(inAside);
	await userEvent.click(form.getByRole("button", { name: "Send" }));
}

const question = () => screen.queryByRole("dialog", { name: UNSAVED_QUESTION });

type Place = { place: string; href: string; inAside: boolean; key: string };

const HOME: Place = {
	place: "the home page",
	href: "/",
	inAside: false,
	key: HOME_DRAFT_KEY,
};
const PROJECT: Place = {
	place: "a project",
	href: "/p/pr1",
	inAside: false,
	key: projectDraftKey("pr1"),
};
const CONVERSATION: Place = {
	place: "a conversation",
	href: "/c/c1",
	inAside: false,
	key: conversationDraftKey("c1"),
};
const ASIDE: Place = {
	place: "an aside",
	href: "/c/c1?aside=xa1",
	inAside: true,
	key: asideDraftKey("c1", "x1"),
};
const PLACES = [HOME, PROJECT, CONVERSATION, ASIDE];
const OTHERS: Place[] = [
	{ ...PROJECT, href: "/p/pr2" },
	{ ...CONVERSATION, href: "/c/c2" },
	{ ...ASIDE, href: "/c/c1?aside=xa2" },
	{ ...ASIDE, href: "/c/c2?aside=xa1" },
];

const postsOf = (api: ReturnType<typeof mockApi>) =>
	api.requests.filter(
		(r) => r.method === "POST" && r.path.endsWith("/messages"),
	);

beforeEach(() => {
	const { matchMedia } = window;
	vi.stubGlobal("matchMedia", (query: string) =>
		Object.assign(matchMedia(query), { matches: true }),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	sessionStorage.clear();
});

describe("the unsent message, its files and settings", () => {
	it.each(PLACES)(
		"stay on $place across pages and reloads until sent",
		async ({ href, inAside }) => {
			const api = mockServer();
			let app = await renderApp(href);
			const leaveAndComeBack = async () => {
				await goTo(app.router, "/trash");
				await screen.findByRole("heading", { name: "Trash" });
				expect(question()).toBeNull();
				await goTo(app.router, href);
			};
			const reload = async () => {
				app.unmount();
				app = await renderApp(href);
			};
			await write(inAside, "Hello");
			const written = { text: "Hello", files: ["notes.txt"], preset: "Two" };
			await leaveAndComeBack();
			await expectShown(inAside, written);
			await reload();
			await expectShown(inAside, written);

			await send(inAside);
			await waitFor(() => expect(postsOf(api)).toHaveLength(1));
			expect(postsOf(api)[0]?.body).toMatchObject({
				message: { content: [notesPart, { type: "text", text: "Hello" }] },
				generate: { patch: PRESET_TWO },
			});
			await expectShown(inAside, EMPTY);
			expect(question()).toBeNull();
			await leaveAndComeBack();
			await expectShown(inAside, EMPTY);
			await reload();
			await expectShown(inAside, EMPTY);
			expect(sessionStorage.length).toBe(0);
		},
	);

	it.each(PLACES)("of $place are not shown elsewhere", async (place) => {
		mockServer();
		const { router } = await renderApp(place.href);
		await write(place.inAside, "Hello");
		for (const other of [...PLACES, ...OTHERS]) {
			if (other === place) continue;
			await goTo(router, other.href);
			await waitFor(() => expect(router.state.location.href).toBe(other.href));
			await expectShown(other.inAside, EMPTY);
		}
		await goTo(router, place.href);
		await expectShown(place.inAside, {
			text: "Hello",
			files: ["notes.txt"],
			preset: "Two",
		});
	});

	it.each(PLACES)(
		"stay on $place when the settings changes are discarded",
		async ({ href, inAside }) => {
			mockServer();
			const { unmount } = await renderApp(href);
			await write(inAside, "Hello");
			const { form } = await composerIn(inAside);
			await userEvent.click(
				form.getByRole("button", { name: "Discard settings changes" }),
			);
			unmount();
			await renderApp(href);
			await expectShown(inAside, {
				text: "Hello",
				files: ["notes.txt"],
				preset: "One",
			});
		},
	);

	it("change with the version of the aside shown", async () => {
		mockServer();
		await renderApp(ASIDE.href);
		await write(true, "About x1");
		const switchTo = async (name: string) => {
			const pane = queryPane();
			if (pane === null) throw new Error("no aside");
			await userEvent.click(within(pane).getByRole("button", { name }));
		};
		await switchTo("Next version");
		await expectShown(true, EMPTY);
		await switchTo("Previous version");
		await expectShown(true, {
			text: "About x1",
			files: ["notes.txt"],
			preset: "Two",
		});
	});

	it("stay in the aside when its pane is closed", async () => {
		mockServer();
		const { router } = await renderApp(ASIDE.href);
		await write(true, "Hello");
		await userEvent.click(screen.getByRole("button", { name: "Close aside" }));
		await waitFor(() => expect(queryPane()).toBeNull());
		await goTo(router, ASIDE.href);
		await expectShown(true, {
			text: "Hello",
			files: ["notes.txt"],
			preset: "Two",
		});
	});

	const NOT_APPLICABLE: [string, JsonObject][] = [
		["do not give valid settings", { model: null }],
		["are not settings", { presetId: "p2", unknown: { a: 1 } }],
	];
	it.each(
		PLACES.flatMap((place) =>
			NOT_APPLICABLE.map(([why, settings]) => ({ ...place, why, settings })),
		),
	)(
		"on $place leave the settings alone when the changes $why",
		async ({ href, inAside, key, settings }) => {
			const api = mockServer();
			updateDraft(key, { text: "Hello", settings });
			await renderApp(href);
			await expectShown(inAside, { ...EMPTY, text: "Hello" });
			await send(inAside);
			await waitFor(() => expect(postsOf(api)).toHaveLength(1));
			expect(postsOf(api)[0]?.body).toMatchObject({ generate: {} });
			expect(postsOf(api)[0]?.body).not.toHaveProperty("generate.patch");
			await waitFor(() => expect(sessionStorage.length).toBe(0));
		},
	);
});

describe("a file being uploaded", () => {
	const UPLOADING = "the attachments being uploaded";
	const targetOf = ({ inAside }: Place) =>
		inAside ? `${UPLOADING} in the aside` : UPLOADING;

	async function upload(place: Place) {
		const gate = deferred();
		mockServer({ uploads: gate.promise });
		const app = await renderApp(place.href);
		const { textbox } = await composerIn(place.inAside);
		await userEvent.type(textbox, "Hello");
		await attach(place.inAside);
		await screen.findByLabelText("Uploading");
		return { ...app, finish: gate.resolve };
	}

	it.each(PLACES)(
		"on $place is asked about before the page is left, until it is done",
		async (place) => {
			const { router, finish } = await upload(place);
			await goTo(router, "/trash");
			expect(await screen.findByRole("dialog")).toHaveTextContent(
				`Your changes to ${targetOf(place)} have not been saved.`,
			);
			await answerUnsaved("Keep editing");
			expect(router.state.location.href).toBe(place.href);

			finish();
			const written = { text: "Hello", files: ["notes.txt"], preset: "One" };
			await expectShown(place.inAside, written);
			await goTo(router, "/trash");
			await screen.findByRole("heading", { name: "Trash" });
			expect(question()).toBeNull();
			await goTo(router, place.href);
			await expectShown(place.inAside, written);
		},
	);

	it.each(PLACES)("on $place can be given up", async (place) => {
		const { router, finish } = await upload(place);
		await goTo(router, "/trash");
		await answerUnsaved("Discard changes");
		await screen.findByRole("heading", { name: "Trash" });
		finish();
		await goTo(router, place.href);
		await expectShown(place.inAside, { ...EMPTY, text: "Hello" });
	});

	it.each([
		["another tab of the project", PROJECT, "/p/pr1?tab=documents"],
		["an aside", CONVERSATION, "/c/c1?aside=xa1"],
	])("is not asked about before %s is shown", async (_, place, href) => {
		const { router, finish } = await upload(place);
		await goTo(router, href);
		await waitFor(() => expect(router.state.location.href).toBe(href));
		expect(question()).toBeNull();
		finish();
		await expectShown(false, {
			text: "Hello",
			files: ["notes.txt"],
			preset: "One",
		});
	});

	const click = (name: string) => async () => {
		const pane = queryPane();
		if (pane === null) throw new Error("no aside");
		await userEvent.click(within(pane).getByRole("button", { name }));
	};
	const expectAside = (id: string) => () =>
		expect(
			queryPane()?.querySelector(`article[data-message-id="${id}"]`),
		).toBeTruthy();
	it.each<{
		way: string;
		leave: (app: App) => Promise<unknown>;
		done: () => void;
	}>([
		{
			way: "the pane is closed",
			leave: click("Close aside"),
			done: () => expect(queryPane()).toBeNull(),
		},
		{
			way: "the URL closes the pane",
			leave: ({ router }) => goTo(router, "/c/c1"),
			done: () => expect(queryPane()).toBeNull(),
		},
		{
			way: "the URL shows another aside",
			leave: ({ router }) => goTo(router, "/c/c1?aside=xa2"),
			done: expectAside("x2"),
		},
		{
			way: "another version of the aside is shown",
			leave: click("Next version"),
			done: expectAside("x2"),
		},
	])("in an aside is asked about before $way", async ({ leave, done }) => {
		const app = await upload(ASIDE);
		await leave(app);
		expect(await screen.findByRole("dialog")).toHaveTextContent(
			`Your changes to ${UPLOADING} in the aside have not been saved.`,
		);
		await answerUnsaved("Keep editing");
		expectAside("x1")();
		expect(screen.getByLabelText("Uploading")).toBeInTheDocument();
		await leave(app);
		await answerUnsaved("Discard changes");
		await waitFor(done);
		expect(question()).toBeNull();
		app.finish();
	});

	it("in an aside is not asked about before a newer message of it is shown", async () => {
		const { router, finish } = await upload(ASIDE);
		await goTo(router, "/c/c1?aside=x1");
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ aside: "x1" }),
		);
		expect(question()).toBeNull();
		finish();
		await expectShown(true, {
			text: "Hello",
			files: ["notes.txt"],
			preset: "One",
		});
	});

	it("in an aside is asked about before its first message is sent again", async () => {
		const app = await upload(ASIDE);
		const root = await waitFor(() => {
			const article = queryPane()?.querySelector<HTMLElement>(
				'article[data-message-id="x1"]',
			);
			if (article == null) throw new Error("no root");
			return within(article);
		});
		await userEvent.click(root.getByRole("button", { name: "Edit" }));
		const editor = await root.findByRole("textbox", { name: "Edit message" });
		await userEvent.type(editor, " again");
		const sendEdit = () =>
			userEvent.click(root.getByRole("button", { name: "Send" }));
		await sendEdit();
		await answerUnsaved("Keep editing");
		await waitFor(() =>
			expect(root.getByRole("button", { name: "Send" })).toBeEnabled(),
		);
		expect(editor).toHaveValue("Text of x1 again");
		expect(screen.getByLabelText("Uploading")).toBeInTheDocument();
		await sendEdit();
		await answerUnsaved("Discard changes");
		await waitFor(() =>
			expect(app.router.state.location.search).toEqual({ aside: "sa1" }),
		);
		await expectShown(true, EMPTY);
	});
});
