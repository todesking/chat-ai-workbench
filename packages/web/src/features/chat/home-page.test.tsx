import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../api/queries.ts";
import { conversation, message } from "../../test-fixtures.ts";
import {
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const created = conversation.withoutMessages("new1", { title: null });

const userMessage = message.user("u1", {
	conversationId: "new1",
	text: "Hello",
});

const assistantMessage = message.reply("a1", {
	conversationId: "new1",
	parentId: "u1",
	generation: { id: "g1", status: "running" },
});

const opened = conversation.detail("new1", {
	title: null,
	messages: [userMessage, assistantMessage],
});

// Lets a navigation started by a response take effect.
async function settle() {
	await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

describe("HomePage", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("creates a conversation on the first send and opens it", async () => {
		let failMessages = true;
		const api = mockApi([
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() =>
					failMessages
						? new Reply(500, { error: { code: "internal", message: "Oops" } })
						: {
								messages: [userMessage, assistantMessage],
								generation: { id: "g1", messageId: "a1" },
							},
			],
			["GET", /^\/api\/conversations\/new1$/, () => opened],
		]);
		const { router } = await renderApp("/");
		const user = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await user.type(textbox, "Hello");
		await user.keyboard("{Control>}{Enter}{/Control}");
		await waitFor(() =>
			expect(shownToasts()).toEqual([["Could not send the message", "Oops"]]),
		);
		expect(router.state.location.pathname).toBe("/");
		expect(textbox).toHaveValue("Hello");
		expect(
			api.requests.filter((r) => r.path === "/api/conversations/new1"),
		).toEqual([]);

		failMessages = false;
		await user.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		expect(await screen.findByText("Hello")).toBeInTheDocument();
		expect(screen.getByText("Generating...")).toBeInTheDocument();

		const paths = api.requests.map((r) => `${r.method} ${r.path}`);
		expect(paths.indexOf("GET /api/conversations/new1")).toBeGreaterThan(
			paths.indexOf("POST /api/conversations/new1/messages"),
		);
		expect(paths.indexOf("GET /api/conversations/new1")).toBeLessThan(
			paths.lastIndexOf("POST /api/conversations/new1/messages"),
		);
		const posts = api.requests.filter((r) => r.method === "POST");
		expect(posts.map((r) => r.path)).toEqual([
			"/api/conversations",
			"/api/conversations/new1/messages",
			"/api/conversations/new1/messages",
		]);
		expect(posts[1]?.body).toEqual({
			parentId: null,
			message: { role: "user", content: [{ type: "text", text: "Hello" }] },
			generate: {},
		});
	});

	it.each([
		{
			state: "in the trash",
			fetched: () => ({ ...created, deletedAt: 3, messages: [] }),
		},
		{
			state: "gone",
			fetched: () =>
				new Reply(404, {
					error: { code: "not_found", message: "No conversation" },
				}),
		},
	])(
		"sends again to a new conversation when the created one is $state",
		async ({ fetched }) => {
			let count = 0;
			const api = mockApi([
				[
					"POST",
					/^\/api\/conversations$/,
					() => {
						count += 1;
						return { ...created, id: `new${count}` };
					},
				],
				[
					"POST",
					/^\/api\/conversations\/new1\/messages$/,
					() =>
						new Reply(500, { error: { code: "internal", message: "Oops" } }),
				],
				[
					"POST",
					/^\/api\/conversations\/new2\/messages$/,
					() => ({
						messages: [userMessage, assistantMessage],
						generation: { id: "g1", messageId: "a1" },
					}),
				],
				["GET", /^\/api\/conversations\/new1$/, fetched],
				[
					"GET",
					/^\/api\/conversations\/new2$/,
					() => ({ ...opened, id: "new2" }),
				],
			]);
			const { router } = await renderApp("/");
			const user = userEvent.setup();
			await user.type(
				await screen.findByRole("textbox", { name: "Message" }),
				"Hello{Control>}{Enter}{/Control}",
			);
			expect(await screen.findByText("Oops")).toBeInTheDocument();

			await user.click(screen.getByRole("button", { name: "Send" }));
			await waitFor(() =>
				expect(router.state.location.pathname).toBe("/c/new2"),
			);
			expect(
				api.requests.filter((r) => r.method === "POST").map((r) => r.path),
			).toEqual([
				"/api/conversations",
				"/api/conversations/new1/messages",
				"/api/conversations",
				"/api/conversations/new2/messages",
			]);
		},
	);

	it("fails the send when the created conversation cannot be checked", async () => {
		const api = mockApi([
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => new Reply(500, { error: { code: "internal", message: "Oops" } }),
			],
			[
				"GET",
				/^\/api\/conversations\/new1$/,
				() =>
					new Reply(500, {
						error: { code: "internal", message: "Cannot check" },
					}),
			],
		]);
		await renderApp("/");
		const user = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await user.type(textbox, "Hello{Control>}{Enter}{/Control}");
		expect(await screen.findByText("Oops")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByText("Cannot check")).toBeInTheDocument();
		expect(textbox).toHaveValue("Hello");
		expect(
			api.requests.filter((r) => r.method === "POST").map((r) => r.path),
		).toEqual(["/api/conversations", "/api/conversations/new1/messages"]);
	});

	it("stays on the conversation opened while the first message is being sent", async () => {
		const gate = deferred();
		const other = conversation.detail("c2", { title: "Other chat" });
		const api = mockApi([
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				async () => {
					await gate.promise;
					return {
						messages: [userMessage, assistantMessage],
						generation: { id: "g1", messageId: "a1" },
					};
				},
			],
			["GET", /^\/api\/conversations\/c2$/, () => other],
		]);
		const { router, queryClient } = await renderApp("/");
		const lists = () =>
			api.requests.filter(
				(r) => r.method === "GET" && r.path === "/api/conversations",
			).length;
		await userEvent.type(
			await screen.findByRole("textbox", { name: "Message" }),
			"Hello{Control>}{Enter}{/Control}",
		);
		await waitFor(() =>
			expect(
				api.requests.some((r) => r.path === "/api/conversations/new1/messages"),
			).toBe(true),
		);
		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c2" },
			}),
		);
		expect(
			await screen.findByRole("heading", { name: "Other chat" }),
		).toBeInTheDocument();
		const fetched = lists();

		gate.resolve();
		await waitFor(() => expect(queryClient.isMutating()).toBe(0));
		await waitFor(() => expect(lists()).toBeGreaterThan(fetched));
		await settle();
		expect(router.state.location.pathname).toBe("/c/c2");
		expect(
			screen.getByRole("heading", { name: "Other chat" }),
		).toBeInTheDocument();
		// The new conversation is kept for when it is opened.
		expect(
			queryClient.getQueryData(queryKeys.conversation("new1")),
		).toMatchObject({ activeLeafId: "a1" });
	});

	it("sends the attached files with the first message", async () => {
		const file = {
			type: "file",
			blobHash: "b".repeat(64),
			mediaType: "application/pdf",
			filename: "paper.pdf",
		};
		const api = mockApi([
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/blobs$/,
				() => ({
					hash: file.blobHash,
					mediaType: file.mediaType,
					size: 3,
					filename: file.filename,
				}),
			],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [{ ...userMessage, content: [file] }, assistantMessage],
					generation: { id: "g1", messageId: "a1" },
				}),
			],
			[
				"GET",
				/^\/api\/conversations\/new1$/,
				() => ({
					...opened,
					messages: [{ ...userMessage, content: [file] }, assistantMessage],
				}),
			],
		]);
		const { router } = await renderApp("/");
		const user = userEvent.setup();
		await screen.findByRole("textbox", { name: "Message" });
		await user.upload(
			screen.getByLabelText("Files to attach"),
			new File(["pdf"], "paper.pdf", { type: "application/pdf" }),
		);
		const send = screen.getByRole("button", { name: "Send" });
		await waitFor(() => expect(send).toBeEnabled());
		await user.click(send);
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		expect(
			await screen.findByRole("link", { name: "paper.pdf" }),
		).toHaveAttribute("href", `/api/blobs/${file.blobHash}`);
		const post = api.requests.find(
			(r) => r.path === "/api/conversations/new1/messages",
		);
		expect(post?.body).toEqual({
			parentId: null,
			message: { role: "user", content: [file] },
			generate: {},
		});
	});

	it("sends settings changes based on the default preset with the first message", async () => {
		const api = mockApi([
			[
				"GET",
				/^\/api\/config\/app$/,
				() => ({
					defaultPresetId: "p1",
					titleGeneration: null,
					ui: { submitKey: "mod+enter" },
				}),
			],
			[
				"GET",
				/^\/api\/presets$/,
				() => [
					{
						id: "p1",
						name: "Default",
						settings: { provider: "p", model: "m", system: "Hi" },
					},
				],
			],
			["GET", /^\/api\/providers$/, () => []],
			["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [userMessage, assistantMessage],
					generation: { id: "g1", messageId: "a1" },
				}),
			],
		]);
		await renderApp("/");
		const user = userEvent.setup();
		expect(
			await screen.findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Default");
		await user.click(
			screen.getByRole("button", { name: "Generation settings" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		await user.clear(await dialog.findByLabelText("System prompt"));
		await user.click(dialog.getByRole("button", { name: "Apply" }));
		expect(
			await screen.findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Default(modified)");

		await user.type(
			screen.getByRole("textbox", { name: "Message" }),
			"Hello{Control>}{Enter}{/Control}",
		);
		await waitFor(() =>
			expect(
				api.requests.find((r) => r.path === "/api/conversations/new1/messages")
					?.body,
			).toEqual({
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Hello" }] },
				generate: { patch: { system: null } },
			}),
		);
	});

	it("shows the title of a conversation whose reply is done by the time it is fetched", async () => {
		let title: string | null = null;
		mockApi([
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [userMessage, assistantMessage],
					generation: { id: "g1", messageId: "a1" },
				}),
			],
			[
				"GET",
				/^\/api\/conversations\/new1$/,
				() =>
					conversation.detail("new1", {
						title,
						messages: [
							userMessage,
							message.reply("a1", {
								conversationId: "new1",
								parentId: "u1",
								text: "Quick reply",
							}),
						],
					}),
			],
		]);
		const { router } = await renderApp("/");
		const user = userEvent.setup();
		await user.type(
			await screen.findByRole("textbox", { name: "Message" }),
			"Hello{Control>}{Enter}{/Control}",
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		expect(await screen.findByText("Quick reply")).toBeInTheDocument();

		title = "Generated title";
		appEvents().onEvent({ type: "conversation", id: "new1", detail: true });
		expect(
			await screen.findByRole("heading", { name: "Generated title" }),
		).toBeInTheDocument();
	});

	it("keeps the unsent text across pages until it is sent", async () => {
		mockApi([
			["POST", /^\/api\/conversations$/, () => created],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [userMessage, assistantMessage],
					generation: { id: "g1", messageId: "a1" },
				}),
			],
			["GET", /^\/api\/conversations\/new1$/, () => opened],
		]);
		const { router } = await renderApp("/");
		const user = userEvent.setup();
		const message = () => screen.getByRole("textbox", { name: "Message" });
		const openHome = async () => {
			await act(() => router.navigate({ to: "/" }));
			expect(
				await screen.findByRole("heading", { name: "New chat" }),
			).toBeInTheDocument();
		};
		await user.type(
			await screen.findByRole("textbox", { name: "Message" }),
			"Hello",
		);

		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "new1" },
			}),
		);
		expect(await screen.findByText("Generating...")).toBeInTheDocument();
		expect(message()).toHaveValue("");
		await openHome();
		expect(message()).toHaveValue("Hello");

		await user.keyboard("{Control>}{Enter}{/Control}");
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		await openHome();
		expect(message()).toHaveValue("");
	});

	it("tells when there is no default preset", async () => {
		mockApi([["GET", /^\/api\/presets$/, () => []]]);
		await renderApp("/");
		expect(
			await screen.findByText("No default preset is set"),
		).toBeInTheDocument();
	});
});
